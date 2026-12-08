/** @jest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { FinanceExtractResponse, FinanceVoucher } from '@enterprise-platform/contracts-finance';
import { authFetch } from '@enterprise-platform/shared-ui';
import { financeFetch, financePost, financePut } from '../finance-api';
import { MODULE_EMBED_MESSAGE } from '@enterprise-platform/feature-module-shell';
import VoucherFormScreen, { allocationProblem, buildRequest } from './voucher-form-screen';

const mockPush = jest.fn();
let mockQuery = '';
let mockPathname = '/modules/finance/receipts/new';
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(mockQuery),
  usePathname: () => mockPathname,
}));
/** Công ty đã bật Trợ lý chưa; mặc định tắt để các test cũ không gọi Trợ lý. */
let mockAssistantEnabled = false;
jest.mock('@enterprise-platform/feature-module-shell', () => ({
  ...jest.requireActual('@enterprise-platform/feature-module-shell'),
  loadAssistantEnabled: () => Promise.resolve(mockAssistantEnabled),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({ ...jest.requireActual('@enterprise-platform/shared-ui'), authFetch: jest.fn() }));
const assistantFetch = authFetch as jest.MockedFunction<typeof authFetch>;
const mockUpload = jest.fn();
jest.mock('../attachment-upload', () => {
  const actual = jest.requireActual('../attachment-upload');
  return { ...actual, uploadFinanceAttachment: (...args: unknown[]) => mockUpload(...args), removeFinanceAttachment: jest.fn() };
});
jest.mock('../finance-api', () => {
  const actual = jest.requireActual('../finance-api');
  return { ...actual, financeFetch: jest.fn(), financePost: jest.fn(), financePut: jest.fn() };
});

const fetchMock = financeFetch as jest.MockedFunction<typeof financeFetch>;
const postMock = financePost as jest.MockedFunction<typeof financePost>;
const putMock = financePut as jest.MockedFunction<typeof financePut>;

const CATALOGS = {
  reasons: [{ id: 'r1', kind: 'RECEIPT', code: 'THU', name: 'Thu tiền hàng', isActive: true, note: null }],
  counterpartyGroups: [{ id: 'g1', code: 'KH', name: 'Khách hàng', isActive: true }],
};

const PROJECTS = [
  { id: 'p1', code: 'DA001', name: 'Trạm biến áp Đà Nẵng', status: 'active' },
  { id: 'p2', code: 'DA002', name: 'Đường dây 110kV', status: 'planning' },
];

beforeEach(() => {
  jest.clearAllMocks();
  mockAssistantEnabled = false;
  mockQuery = '';
  mockPathname = '/modules/finance/receipts/new';
  fetchMock.mockImplementation(async (path: string) => {
    if (path.startsWith('/catalogs')) return CATALOGS as never;
    if (path.startsWith('/accounts')) return [{ id: 'a1', code: 'VCB', name: 'Vietcombank', accountType: 'BANK', accountNumber: '001', isActive: true, balance: 5_000_000 }] as never;
    if (path.startsWith('/vouchers/next-code')) return { code: 'NHAP_PT_2610_0005' } as never;
    if (path === '/workspace/projects') return { items: PROJECTS, truncated: false } as never;
    if (path === '/settings') return { booksLockedUntil: null, allowSelfApproval: false, requireAllocation: false } as never;
    throw new Error(`route lạ ${path}`);
  });
  postMock.mockResolvedValue({ id: 'v1', code: 'NHAP_PT_2610_0005', revision: 1, status: 'DRAFT' } as FinanceVoucher as never);
});

describe('Form tạo phiếu thu', () => {
  it('hiện mã phiếu dự kiến, các nhãn theo loại phiếu và không dùng thẻ select tĩnh', async () => {
    const { container } = render(<VoucherFormScreen kind="RECEIPT" />);
    expect(await screen.findByDisplayValue('NHAP_PT_2610_0005')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Tạo mới phiếu thu' })).toBeTruthy();
    for (const label of ['Nội dung thu', 'Lý do thu', 'Tài khoản thu', 'Đối tượng thu', 'Hạch toán nội bộ', 'Ngày thu', 'Ngày hạch toán']) {
      expect(screen.getAllByText(label, { exact: false }).length).toBeGreaterThan(0);
    }
    expect(container.querySelector('select')).toBeNull();
  });

  it('dán ảnh vào Ghi chú: ảnh tự chuyển sang mục Đính kèm (chờ tải lên khi lưu), ngay cả khi phiếu chưa lưu', async () => {
    render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    const note = document.querySelector('.finance-note-prose') as HTMLElement;
    const file = new File(['x'], 'image.png', { type: 'image/png' });
    fireEvent.paste(note, { clipboardData: { files: [file], items: [], types: ['Files'], getData: () => '' } });
    const list = await screen.findByRole('list', { name: 'Tệp đính kèm' });
    expect(within(list).getByText(/^anh-dan-\d+-1\.png$/)).toBeTruthy();
    expect(within(list).getByText('Sẽ tải lên khi lưu')).toBeTruthy();
    expect(note.querySelector('img')).toBeNull();
  });

  it('tổng tiền và thuế tính theo số lượng nhân số tiền của từng dòng, cập nhật khi sửa và khi xoá dòng', async () => {
    render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    fireEvent.change(screen.getByLabelText('Số lượng dòng 1'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Số tiền dòng 1'), { target: { value: '150.000' } });
    expect(screen.getByLabelText('Thành tiền dòng 1').textContent).toBe('300.000');
    expect(screen.getByTestId('voucher-total').textContent).toBe('300.000');

    fireEvent.click(screen.getByRole('button', { name: /Thêm dòng/ }));
    fireEvent.change(screen.getByLabelText('Số tiền dòng 2'), { target: { value: '50000' } });
    expect(screen.getByTestId('voucher-total').textContent).toBe('350.000');

    fireEvent.click(screen.getByLabelText('Bao gồm thuế'));
    fireEvent.change(screen.getByLabelText('Thuế suất (%)'), { target: { value: '10' } });
    expect(screen.getByText(/Trong đó thuế: 31\.818,18/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Xoá dòng 2' }));
    expect(screen.getByTestId('voucher-total').textContent).toBe('300.000');
    expect((screen.getByRole('button', { name: 'Xoá dòng 1' }) as HTMLButtonElement).disabled).toBe(true); // luôn còn ít nhất một dòng
  });

  it('gửi duyệt: lưu phiếu rồi gọi thêm bước gửi duyệt, chuyển tới trang chi tiết', async () => {
    render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    fireEvent.change(screen.getByPlaceholderText('Nội dung thu'), { target: { value: 'Thu tiền hàng đợt 1' } });
    fireEvent.change(screen.getByLabelText('Diễn giải dòng 1'), { target: { value: 'Hàng A' } });
    fireEvent.change(screen.getByLabelText('Số tiền dòng 1'), { target: { value: '120000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    const [path, body] = postMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe('/vouchers');
    expect(body).toMatchObject({ kind: 'RECEIPT', content: 'Thu tiền hàng đợt 1', lines: [{ description: 'Hàng A', quantity: 1, unitAmount: 120000, total: 120000 }] });
    expect(postMock.mock.calls[1][0]).toBe('/vouchers/v1/submit');
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/receipts/v1'));
  });

  it('trong popup nhúng (/embed): lưu xong quay về phiếu trong khung nhúng và báo bên chủ tải lại hồ sơ', async () => {
    mockPathname = '/modules/finance/embed/receipts/v1/edit';
    const parent = { postMessage: jest.fn() };
    const original = Object.getOwnPropertyDescriptor(window, 'parent');
    Object.defineProperty(window, 'parent', { configurable: true, value: parent });
    try {
      render(<VoucherFormScreen kind="RECEIPT" />);
      await screen.findByDisplayValue('NHAP_PT_2610_0005');
      fireEvent.change(screen.getByPlaceholderText('Nội dung thu'), { target: { value: 'Thu tiền hàng đợt 1' } });
      fireEvent.change(screen.getByLabelText('Diễn giải dòng 1'), { target: { value: 'Hàng A' } });
      fireEvent.change(screen.getByLabelText('Số tiền dòng 1'), { target: { value: '120000' } });
      fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
      await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/embed/receipts/v1'));
      expect(parent.postMessage).toHaveBeenCalledWith({ type: MODULE_EMBED_MESSAGE.changed }, window.location.origin);
    } finally {
      if (original) Object.defineProperty(window, 'parent', original);
    }
  });

  it('trong popup nhúng: không còn tiêu đề trang và thẻ bao quanh; nút ở chân nằm bên phải, Hủy bỏ trước và nút chính ngoài cùng', async () => {
    mockPathname = '/modules/finance/embed/receipts/v1/edit';
    const { container } = render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    expect(container.querySelector('header')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(container.querySelector('.shadow-sm.rounded-xl')).toBeNull();
    const footer = container.querySelector('footer') as HTMLElement;
    expect(footer.className).toContain('justify-end');
    expect(Array.from(footer.querySelectorAll('button')).map((button) => (button.textContent ?? '').trim())).toEqual([
      'Hủy bỏ',
      'Gửi duyệt',
    ]);
  });

  it('trang đầy đủ (ngoài popup) giữ tiêu đề, thẻ bao quanh và nút chính đứng trước, căn trái như cũ', async () => {
    const { container } = render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Tạo mới phiếu thu');
    expect(container.querySelector('.shadow-sm.rounded-xl')).not.toBeNull();
    const footer = container.querySelector('footer') as HTMLElement;
    expect(footer.className).not.toContain('justify-end');
    expect(Array.from(footer.querySelectorAll('button')).map((button) => (button.textContent ?? '').trim())).toEqual([
      'Gửi duyệt',
      'Hủy bỏ',
    ]);
  });

  it('lỗi từ máy chủ hiện trên form (kèm từng điều kiện gửi duyệt chưa đạt) và không chuyển trang', async () => {
    const { FinanceApiError } = jest.requireActual('../finance-api') as typeof import('../finance-api');
    postMock.mockRejectedValueOnce(new FinanceApiError('Chọn lý do thu. Chọn tài khoản thu.', 422, 'FINANCE_SUBMIT_INVALID', ['Chọn lý do thu.', 'Chọn tài khoản thu.']));
    render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    fireEvent.change(screen.getByPlaceholderText('Nội dung thu'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Chọn lý do thu.');
    expect(alert.textContent).toContain('Chọn tài khoản thu.');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('còn thiếu trường bắt buộc: vẫn lưu nháp, cảnh báo đúng các trường còn thiếu, đánh dấu từng ô và ở lại form', async () => {
    const { FinanceApiError } = jest.requireActual('../finance-api') as typeof import('../finance-api');
    postMock
      .mockResolvedValueOnce({ id: 'v1', code: 'NHAP_PT_2610_0005', revision: 1, status: 'DRAFT' } as never)
      .mockRejectedValueOnce(
        new FinanceApiError('Còn thiếu: Lý do thu, Tài khoản thu.', 422, 'FINANCE_SUBMIT_INVALID', [
          'Còn thiếu: Lý do thu, Tài khoản thu.',
        ]),
      );
    render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    // Chưa bấm lưu thì chưa đánh dấu ô nào.
    expect(screen.queryByText('Chưa nhập: bắt buộc để duyệt ghi sổ')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Nội dung thu'), { target: { value: 'Thu tiền hàng đợt 1' } });
    fireEvent.change(screen.getByLabelText('Diễn giải dòng 1'), { target: { value: 'Hàng A' } });
    fireEvent.change(screen.getByLabelText('Số tiền dòng 1'), { target: { value: '120000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    const warning = await screen.findByRole('alert', { name: 'Phiếu còn thiếu thông tin' });
    expect(warning.textContent).toContain('Đã lưu nháp NHAP_PT_2610_0005 nhưng chưa gửi duyệt được.');
    expect(warning.textContent).toContain('Còn thiếu: Lý do thu, Tài khoản thu.');
    // Hai ô còn trống được đánh dấu: lý do, tài khoản. Đối tượng thu và người nộp tiền không bắt buộc.
    expect(screen.getAllByText('Chưa nhập: bắt buộc để duyệt ghi sổ')).toHaveLength(2);
    expect(postMock.mock.calls.map(([path]) => path)).toEqual(['/vouchers', '/vouchers/v1/submit']);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('phiếu chi từ tài khoản ngân hàng: người nhận, số tài khoản, ngân hàng vẫn không bắt buộc', async () => {
    mockPathname = '/modules/finance/payments/new';
    render(<VoucherFormScreen kind="PAYMENT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    fireEvent.click(screen.getByPlaceholderText('Chọn tài khoản chi'));
    fireEvent.click(await screen.findByRole('option', { name: /Vietcombank/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    await waitFor(() => expect(postMock).toHaveBeenCalled());
    // Chỉ lý do, nội dung bị đánh dấu; đối tượng chi, người nhận, số tài khoản, ngân hàng để trống vẫn được.
    expect(screen.getAllByText('Chưa nhập: bắt buộc để duyệt ghi sổ').length).toBe(2);
    expect(screen.getByText('Số tiền phải lớn hơn 0 để duyệt ghi sổ')).toBeTruthy();
  });

  it('nhân bản (?from=id): điền sẵn dữ liệu phiếu nguồn, lấy mã mới và đặt lại ngày hôm nay, không copy tệp đính kèm', async () => {
    mockQuery = 'from=src1';
    fetchMock.mockImplementation(async (path: string) => {
      if (path === '/vouchers/src1')
        return {
          id: 'src1',
          kind: 'RECEIPT',
          voucherDate: '2026-09-01',
          postingDate: '2026-09-01',
          content: 'Thu tiền hàng gốc',
          reasonId: 'r1',
          accountId: 'a1',
          destAccountId: null,
          counterpartyGroupId: 'g1',
          allocation: null,
          taxIncluded: false,
          taxRate: 0,
          note: '',
          totalAmount: 500_000,
          lines: [{ id: 'l1', lineNo: 1, description: 'Hàng gốc', quantity: 1, unitAmount: 500_000, total: 500_000 }],
          invoices: [],
          relatedProjects: [],
          attachments: [{ id: 'att1', fileName: 'cu.pdf', contentType: 'application/pdf', sizeBytes: 10, uploadedBy: null, uploadedByName: null, uploadedAt: '2026-09-01T00:00:00.000Z', purpose: 'ATTACHMENT' }],
        } as never;
      if (path.startsWith('/catalogs')) return CATALOGS as never;
      if (path.startsWith('/accounts')) return [{ id: 'a1', code: 'VCB', name: 'Vietcombank', accountType: 'BANK', accountNumber: '001', isActive: true, balance: 5_000_000 }] as never;
      if (path.startsWith('/vouchers/next-code')) return { code: 'PT_9_10_2026' } as never;
      if (path === '/workspace/projects') return { items: PROJECTS, truncated: false } as never;
      throw new Error(`route lạ ${path}`);
    });
    render(<VoucherFormScreen kind="RECEIPT" />);
    // Mã phiếu lấy mới, không phải mã (hay nội dung) hiển thị như đang sửa phiếu nguồn.
    expect(await screen.findByDisplayValue('PT_9_10_2026')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Tạo mới phiếu thu' })).toBeTruthy();
    expect((screen.getByPlaceholderText('Nội dung thu') as HTMLInputElement).value).toBe('Thu tiền hàng gốc');
    expect((screen.getByLabelText('Diễn giải dòng 1') as HTMLInputElement).value).toBe('Hàng gốc');
    expect(screen.getByTestId('voucher-total').textContent).toBe('500.000');
    // Ngày đặt lại hôm nay (giả lập hiện tại là 2026-10-14 ở các test khác), không giữ ngày của phiếu nguồn.
    expect(screen.queryByDisplayValue('01/09/2026')).toBeNull();
    // Không copy tệp đính kèm của phiếu nguồn.
    expect(screen.queryByText('cu.pdf')).toBeNull();
  });
});

/** Mở danh sách của ô SearchableSelect rồi chọn một mục theo tên. */
async function pick(input: HTMLElement, name: RegExp) {
  fireEvent.click(input);
  fireEvent.click(await screen.findByRole('option', { name }));
}

describe('Hạch toán nội bộ và dự án liên quan', () => {
  const open = async () => {
    render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    fireEvent.change(screen.getByPlaceholderText('Nội dung thu'), { target: { value: 'Thu tiền dự án' } });
  };

  it('mặc định không hạch toán: không có ô công việc, không gửi hạch toán', async () => {
    await open();
    expect(screen.queryByPlaceholderText('Chọn công việc')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    expect((postMock.mock.calls[0][1] as Record<string, unknown>).allocation).toBeNull();
  });

  it('hạch toán nội bộ chỉ ở cấp dự án: chọn dự án là gửi hạch toán cho dự án, không có công việc', async () => {
    await open();
    await pick(screen.getByPlaceholderText('Không hạch toán'), /DA001/);
    expect(screen.queryByPlaceholderText('Chọn công việc')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    expect((postMock.mock.calls[0][1] as Record<string, unknown>).allocation).toEqual({ type: 'PROJECT', projectId: 'p1' });
    // Không còn gọi API công việc của dự án: hạch toán không xuống công việc.
    expect(fetchMock.mock.calls.some(([path]) => String(path).includes('/work-items'))).toBe(false);
  });

  it('bỏ dự án đã chọn thì không gửi hạch toán', async () => {
    await open();
    await pick(screen.getByPlaceholderText('Không hạch toán'), /DA001/);
    const input = screen.getByDisplayValue(/DA001/);
    fireEvent.click(within(input.parentElement as HTMLElement).getByRole('button', { name: 'Xoá tìm kiếm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    expect((postMock.mock.calls[0][1] as Record<string, unknown>).allocation).toBeNull();
  });

  it('đối tượng liên quan là dự án: thêm nhiều dự án, không thêm trùng, bỏ từng dự án, gửi danh sách id', async () => {
    await open();
    fireEvent.click(screen.getByText('Đối tượng liên quan'));
    await pick(screen.getByPlaceholderText('Chọn dự án liên quan'), /DA002/);
    await pick(screen.getByPlaceholderText('Chọn dự án liên quan'), /DA001/);
    const chips = screen.getByRole('list', { name: 'Dự án liên quan' });
    expect(chips.textContent).toContain('DA001 - Trạm biến áp Đà Nẵng');
    expect(chips.textContent).toContain('DA002 - Đường dây 110kV');
    // Dự án đã chọn không còn trong danh sách để thêm lần nữa.
    fireEvent.click(screen.getByPlaceholderText('Chọn dự án liên quan'));
    expect(screen.queryByRole('option', { name: /DA001/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Bỏ dự án liên quan DA001/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    expect((postMock.mock.calls[0][1] as Record<string, unknown>).relatedProjectIds).toEqual(['p2']);
  });

  it('dự án đang hạch toán không xuất hiện trong danh sách dự án liên quan', async () => {
    await open();
    await pick(screen.getByPlaceholderText('Không hạch toán'), /DA001/);
    fireEvent.click(screen.getByText('Đối tượng liên quan'));
    fireEvent.click(screen.getByPlaceholderText('Chọn dự án liên quan'));
    expect(screen.queryByRole('option', { name: /DA001/ })).toBeNull();
    expect(screen.getByRole('option', { name: /DA002/ })).toBeTruthy();
  });

  it('Workspace không khả dụng: báo ở ô dự án, phiếu không hạch toán vẫn lưu được', async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/catalogs')) return CATALOGS as never;
      if (path.startsWith('/accounts')) return [] as never;
      if (path.startsWith('/vouchers/next-code')) return { code: 'NHAP_PT_2610_0005' } as never;
      throw new Error('Workspace đang không khả dụng.');
    });
    await open();
    // Cùng một gợi ý ở ô Dự án và ở mục Đối tượng liên quan (mục này đang thu gọn).
    expect((await screen.findAllByText(/Workspace đang không khả dụng\. Phiếu vẫn lưu được/)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
  });

  it('kiểm tra hạch toán chưa đủ thông tin', () => {
    expect(allocationProblem({ allocType: '', allocProjectId: '' })).toBeNull();
    expect(allocationProblem({ allocType: 'PROJECT', allocProjectId: '' })).toBe('Chọn dự án để hạch toán.');
    expect(allocationProblem({ allocType: 'PROJECT', allocProjectId: 'p1' })).toBeNull();
  });

});

describe('Đính kèm trong form', () => {
  const file = (name: string, size = 1000) => new File([new Uint8Array(size)], name, { type: 'application/pdf' });
  const choose = async (files: File[]) => {
    fireEvent.change(await screen.findByLabelText('Chọn tệp đính kèm'), { target: { files } });
  };

  it('tệp chọn trước được tải lên SAU khi lưu và TRƯỚC khi gửi duyệt', async () => {
    const order: string[] = [];
    postMock.mockImplementation(async (path: string) => {
      order.push(path);
      return { id: 'v1', code: 'NHAP_PT_2610_0005', revision: 1 } as never;
    });
    mockUpload.mockImplementation(async (_id: string, f: File) => {
      order.push(`upload:${f.name}`);
      return { id: `id-${f.name}`, fileName: f.name, contentType: 'application/pdf', sizeBytes: f.size, uploadedBy: 'u', uploadedByName: 'An', uploadedAt: '2026-10-14T00:00:00.000Z', purpose: 'ATTACHMENT' as const };
    });
    render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    fireEvent.change(screen.getByPlaceholderText('Nội dung thu'), { target: { value: 'Thu có chứng từ' } });
    await choose([file('hoa-don.pdf'), file('bien-ban.pdf')]);
    expect(screen.getAllByText('Sẽ tải lên khi lưu')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/receipts/v1'));
    expect(order).toEqual(['/vouchers', 'upload:hoa-don.pdf', 'upload:bien-ban.pdf', '/vouchers/v1/submit']);
  });

  it('tải tệp lỗi: phiếu đã lưu nhưng không gửi duyệt, không chuyển trang, tệp lỗi còn trong danh sách để thử lại', async () => {
    postMock.mockResolvedValue({ id: 'v1', code: 'NHAP_PT_2610_0005', revision: 1 } as never);
    mockUpload.mockImplementation(async (_id: string, f: File) => {
      if (f.name === 'loi.pdf') throw new Error('loi.pdf: không tải được tệp lên kho lưu trữ.');
      return { id: `id-${f.name}`, fileName: f.name, contentType: 'application/pdf', sizeBytes: f.size, uploadedBy: 'u', uploadedByName: 'An', uploadedAt: '2026-10-14T00:00:00.000Z', purpose: 'ATTACHMENT' as const };
    });
    render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    fireEvent.change(screen.getByPlaceholderText('Nội dung thu'), { target: { value: 'x' } });
    await choose([file('tot.pdf'), file('loi.pdf')]);
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('đã được lưu nhưng 1 tệp chưa tải lên được');
    expect(alert.textContent).toContain('loi.pdf');
    expect(postMock.mock.calls.map(([path]) => path)).toEqual(['/vouchers']); // chưa gọi /submit
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Gỡ tot.pdf' })).toBeTruthy(); // tệp tốt đã lưu
    expect(screen.getByText('Sẽ tải lên khi lưu')).toBeTruthy(); // tệp lỗi còn chờ
  });

  it('tệp sai định dạng hoặc quá lớn bị chặn ngay lúc chọn và không vào danh sách', async () => {
    render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    await choose([new File([new Uint8Array(10)], 'virus.exe'), file('qua-lon.pdf', 10 * 1024 * 1024 + 1), file('hop-le.pdf')]);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('virus.exe');
    expect(alert.textContent).toContain('qua-lon.pdf');
    expect(screen.getAllByText('Sẽ tải lên khi lưu')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ hop-le.pdf' }));
    expect(screen.queryByText('Sẽ tải lên khi lưu')).toBeNull();
  });
});

describe('Form phiếu tạo từ hồ sơ quy trình', () => {
  const sourced = {
    id: 'v9',
    kind: 'RECEIPT',
    code: 'NHAP_PT_2610_0009',
    voucherDate: '2026-10-14',
    postingDate: '2026-10-14',
    content: 'Thu tiền hợp đồng',
    reasonId: null,
    accountId: null,
    counterpartyGroupId: null,
    allocation: null,
    taxIncluded: false,
    taxRate: 0,
    note: null,
    revision: 3,
    approvalMode: 'INHERITED',
    lines: [{ id: 'l1', lineNo: 1, description: 'Thu tiền hợp đồng', quantity: 1, unitAmount: 2_000_000, total: 2_000_000 }],
    invoices: [],
    relatedProjects: [],
    attachments: [],
    source: { instanceId: 'i9', instanceCode: 'PR-0009', definitionName: 'Thu tiền hợp đồng', lockedFields: ['amount', 'content'] },
    permissions: { canEdit: false, sourced: { canEditSourced: true, canPost: true, canReturnSource: true, canTakeOver: false, canRetryReversal: false } },
  } as unknown as FinanceVoucher;

  it('mọi trường lấy từ hồ sơ đều sửa được, kể cả số tiền; chỉ mã phiếu chỉ đọc; Lưu gửi số tiền mới, không gửi duyệt', async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/catalogs')) return CATALOGS as never;
      if (path.startsWith('/accounts')) return [] as never;
      if (path === '/vouchers/v9') return sourced as never;
      if (path === '/workspace/projects') return { items: PROJECTS, truncated: false } as never;
      throw new Error(`route lạ ${path}`);
    });
    putMock.mockResolvedValue({ id: 'v9', code: 'NHAP_PT_2610_0009', revision: 4, status: 'DRAFT' } as never);
    render(<VoucherFormScreen kind="RECEIPT" id="v9" />);
    expect((await screen.findByRole('note')).textContent).toContain('PR-0009');
    expect((screen.getByDisplayValue('NHAP_PT_2610_0009') as HTMLInputElement).disabled).toBe(true); // mã phiếu
    for (const input of screen.getAllByDisplayValue('Thu tiền hợp đồng')) expect((input as HTMLInputElement).disabled).toBe(false); // nội dung và diễn giải dòng
    const amount = screen.getByLabelText('Số tiền dòng 1') as HTMLInputElement;
    expect(amount.disabled).toBe(false);
    expect(screen.getByRole('button', { name: /Thêm dòng/ })).toBeTruthy();
    expect(screen.queryByLabelText('Lấy từ hồ sơ')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Gửi duyệt' })).toBeNull();

    // Hồ sơ đề nghị 2.000.000 nhưng chỉ chi 1.200.000 từ phiếu này; phần còn lại nhân bản sang phiếu khác.
    fireEvent.change(amount, { target: { value: '1200000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    const [path, body] = putMock.mock.calls[0] as [string, { lines: { unitAmount: number }[]; revision: number }];
    expect(path).toBe('/vouchers/v9');
    expect(body.lines[0].unitAmount).toBe(1_200_000);
    expect(body.revision).toBe(3);
    expect(postMock).not.toHaveBeenCalled(); // phiếu có nguồn không gửi duyệt
  });

  it('không được nhập (không được giao bước): báo chỉ kế toán đang được giao mới nhập được', async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/catalogs')) return CATALOGS as never;
      if (path.startsWith('/accounts')) return [] as never;
      if (path === '/vouchers/v9') return { ...sourced, permissions: { canEdit: false, sourced: { canEditSourced: false } } } as never;
      if (path === '/workspace/projects') return { items: PROJECTS, truncated: false } as never;
      throw new Error(`route lạ ${path}`);
    });
    render(<VoucherFormScreen kind="RECEIPT" id="v9" />);
    expect((await screen.findByRole('alert')).textContent).toContain('chỉ kế toán đang được giao bước Tài chính');
  });
});

describe('Chọn tài khoản thu/chi', () => {
  it('quỹ tiền mặt lên đầu danh sách, sau đó các tài khoản khác giữ thứ tự', async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/catalogs')) return CATALOGS as never;
      if (path.startsWith('/accounts'))
        return [
          { id: 'a1', code: 'VCB', name: 'Vietcombank', accountType: 'BANK', accountNumber: '001', isActive: true, balance: 1 },
          { id: 'a2', code: 'TM', name: 'Quỹ tiền mặt', accountType: 'CASH', accountNumber: null, isActive: true, balance: 1 },
          { id: 'a3', code: 'BIDV', name: 'BIDV', accountType: 'BANK', accountNumber: '002', isActive: true, balance: 1 },
        ] as never;
      if (path.startsWith('/vouchers/next-code')) return { code: 'NHAP_PT_2610_0005' } as never;
      if (path === '/workspace/projects') return { items: PROJECTS, truncated: false } as never;
      if (path === '/settings') return { booksLockedUntil: null, allowSelfApproval: false, requireAllocation: false } as never;
      throw new Error(`route lạ ${path}`);
    });
    render(<VoucherFormScreen kind="RECEIPT" />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
    fireEvent.click(screen.getByPlaceholderText('Chọn tài khoản thu'));
    const names = (await screen.findAllByRole('option')).map((option) => option.textContent ?? '');
    expect(names[0]).toContain('Quỹ tiền mặt');
    expect(names[1]).toContain('Vietcombank');
    expect(names[2]).toContain('BIDV');
  });
});

describe('Form lệnh chuyển tiền', () => {
  it('chỉ có hai tài khoản và số tiền, không có chi tiết dòng hay lý do thu chi', async () => {
    render(<VoucherFormScreen kind="TRANSFER" />);
    expect(await screen.findByRole('heading', { name: 'Tạo mới phiếu chuyển tiền' })).toBeTruthy();
    expect(screen.getAllByText('Tài khoản nguồn', { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Tài khoản đích', { exact: false }).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Diễn giải dòng 1')).toBeNull();
    expect(screen.queryByText('Lý do chi')).toBeNull();
  });
});

describe('buildRequest', () => {
  const base = {
    voucherDate: '2026-10-14',
    postingDate: '2026-10-14',
    content: 'Nội dung',
    reasonId: 'r1',
    accountId: 'a1',
    destAccountId: 'a2',
    counterpartyGroupId: 'g1',
    counterpartyName: '',
    counterpartyAccountNo: '',
    counterpartyBank: '',
    allocType: '' as '' | 'PROJECT',
    allocProjectId: '',
    taxIncluded: true,
    taxRate: 8,
    note: '',
    amount: 777,
    lines: [{ key: 1, description: 'A', quantity: 2, unitAmount: 100 }],
    invoices: [
      { key: 1, invoiceNo: 'HD1', invoiceDate: '', taxCode: '', amount: 5 },
      { key: 2, invoiceNo: '  ', invoiceDate: '', taxCode: '', amount: 0 },
    ],
    relatedProjectIds: ['p2', 'p3'],
  };

  it('phiếu thu/chi: gửi dòng chi tiết, bỏ hoá đơn trống, chuỗi rỗng thành null, không gửi tài khoản đích và số tiền', () => {
    const request = buildRequest('PAYMENT', base, 3);
    expect(request).toMatchObject({
      kind: 'PAYMENT',
      revision: 3,
      reasonId: 'r1',
      taxIncluded: true,
      taxRate: 8,
      allocation: null,
      lines: [{ description: 'A', quantity: 2, unitAmount: 100, total: 200 }],
      invoices: [{ invoiceNo: 'HD1', invoiceDate: null, taxCode: null, amount: 5 }],
      relatedProjectIds: ['p2', 'p3'],
    });
    expect(request).not.toHaveProperty('amount');
    expect(request).not.toHaveProperty('destAccountId');
  });

  it('lệnh chuyển tiền: gửi tài khoản đích và số tiền, không gửi dòng chi tiết hay lý do', () => {
    const request = buildRequest('TRANSFER', base);
    expect(request).toMatchObject({ kind: 'TRANSFER', accountId: 'a1', destAccountId: 'a2', amount: 777 });
    expect(request).not.toHaveProperty('lines');
    expect(request).not.toHaveProperty('reasonId');
  });

  it('hạch toán chỉ ở cấp dự án; bỏ hình thức thì không gửi', () => {
    expect(buildRequest('PAYMENT', { ...base, allocType: 'PROJECT', allocProjectId: 'p1' })).toMatchObject({
      allocation: { type: 'PROJECT', projectId: 'p1' },
    });
    expect(buildRequest('PAYMENT', { ...base, allocType: '', allocProjectId: 'p1' })).toMatchObject({ allocation: null });
  });

  it('lệnh chuyển tiền không gửi hạch toán nhưng vẫn gửi dự án liên quan', () => {
    const request = buildRequest('TRANSFER', { ...base, allocType: 'PROJECT', allocProjectId: 'p1' });
    expect(request).not.toHaveProperty('allocation');
    expect(request).toMatchObject({ relatedProjectIds: ['p2', 'p3'] });
  });

  it('không gửi thuế suất khi không bật "Bao gồm thuế"', () => {
    expect(buildRequest('RECEIPT', { ...base, taxIncluded: false })).toMatchObject({ taxIncluded: false, taxRate: 0 });
  });
});

describe('Điền sẵn mặc định khi sửa phiếu từ quy trình', () => {
  const DEFAULTS = { expenseReasonId: 'rc', incomeReasonId: 'rt', expenseAccountId: 'a1', incomeAccountId: 'a1' };
  const catalogs = {
    reasons: [
      { id: 'rt', kind: 'RECEIPT', code: 'THU_DA', name: 'Thu Dự Án', isActive: true, note: null },
      { id: 'rc', kind: 'PAYMENT', code: 'CHI_DA', name: 'Chi Dự Án', isActive: true, note: null },
    ],
    counterpartyGroups: [],
  };
  const accounts = [{ id: 'a1', code: 'TM', name: 'SAVINA - Tiền mặt', accountType: 'CASH', isActive: true, balance: 1 }];
  const voucher = (over: Record<string, unknown> = {}) =>
    ({
      id: 'v9',
      kind: 'PAYMENT',
      code: 'NHAP_PC_0009',
      voucherDate: '2026-10-14',
      postingDate: '2026-10-14',
      content: 'Chi dự án',
      reasonId: null,
      accountId: null,
      counterpartyGroupId: null,
      allocation: null,
      taxIncluded: false,
      taxRate: 0,
      note: null,
      revision: 1,
      approvalMode: 'INHERITED',
      lines: [{ id: 'l1', lineNo: 1, description: 'Chi', quantity: 1, unitAmount: 1000, total: 1000 }],
      invoices: [],
      relatedProjects: [],
      attachments: [],
      source: { sourceModule: 'procedure-engine', instanceId: 'i9', instanceCode: 'PR-0009', lockedFields: [] },
      permissions: { canEdit: false, sourced: { canEditSourced: true } },
      ...over,
    }) as unknown as FinanceVoucher;

  function route(v: FinanceVoucher, defaults: unknown = DEFAULTS) {
    fetchMock.mockImplementation(async (path: string) => {
      if (path.startsWith('/catalogs')) return catalogs as never;
      if (path.startsWith('/accounts')) return accounts as never;
      if (path === '/vouchers/v9') return v as never;
      if (path.startsWith('/vouchers/next-code')) return { code: 'NHAP_PC_0010' } as never;
      if (path === '/workspace/projects') return { items: PROJECTS, truncated: false } as never;
      if (path === '/settings') return { requireAllocation: false, procedureVoucherDefaults: defaults } as never;
      throw new Error(`route lạ ${path}`);
    });
    putMock.mockResolvedValue({ id: 'v9', code: 'NHAP_PC_0009', revision: 2, status: 'DRAFT' } as never);
  }
  async function saveAndBody(label = 'Lưu') {
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(putMock).toHaveBeenCalledTimes(1));
    return putMock.mock.calls[0][1] as { reasonId: string | null; accountId: string | null };
  }

  it('phiếu chi từ quy trình còn trống: điền lý do chi và tài khoản chi mặc định, gửi khi lưu', async () => {
    route(voucher());
    render(<VoucherFormScreen kind="PAYMENT" id="v9" />);
    await screen.findByRole('note');
    expect(await saveAndBody()).toMatchObject({ reasonId: 'rc', accountId: 'a1' });
  });

  it('phiếu thu từ quy trình: dùng lý do thu mặc định', async () => {
    route(voucher({ kind: 'RECEIPT' }));
    render(<VoucherFormScreen kind="RECEIPT" id="v9" />);
    await screen.findByRole('note');
    expect(await saveAndBody()).toMatchObject({ reasonId: 'rt', accountId: 'a1' });
  });

  it('phiếu đã có lý do và tài khoản: không ghi đè', async () => {
    route(voucher({ reasonId: 'rt', accountId: 'a9' }), { ...DEFAULTS, expenseReasonId: 'rc' });
    render(<VoucherFormScreen kind="PAYMENT" id="v9" />);
    await screen.findByRole('note');
    expect(await saveAndBody()).toMatchObject({ reasonId: 'rt', accountId: 'a9' });
  });

  it('tenant chưa cấu hình: để trống như cũ', async () => {
    route(voucher(), { expenseReasonId: null, incomeReasonId: null, expenseAccountId: null, incomeAccountId: null });
    render(<VoucherFormScreen kind="PAYMENT" id="v9" />);
    await screen.findByRole('note');
    expect(await saveAndBody()).toMatchObject({ reasonId: null, accountId: null });
  });

  it('phiếu tạo tay (không có nguồn quy trình): không điền', async () => {
    route(voucher({ approvalMode: 'DIRECT', source: null, permissions: { canEdit: true, sourced: { canEditSourced: false } } }));
    render(<VoucherFormScreen kind="PAYMENT" id="v9" />);
    await screen.findByDisplayValue('NHAP_PC_0009');
    postMock.mockResolvedValue({ id: 'v9', code: 'NHAP_PC_0009', revision: 2, status: 'DRAFT' } as never);
    expect(await saveAndBody('Gửi duyệt')).toMatchObject({ reasonId: null, accountId: null });
  });

  it('tạo mới thủ công: không điền', async () => {
    route(voucher());
    render(<VoucherFormScreen kind="PAYMENT" />);
    await screen.findByDisplayValue('NHAP_PC_0010');
    expect(fetchMock).not.toHaveBeenCalledWith('/vouchers/v9');
  });
});

describe('Form phiếu chi: đọc hoá đơn vừa đính kèm', () => {
  const REF = 'b'.repeat(64);
  const text = (value: string, page = 1) => ({ text: value, page, quote: `… ${value} …`, source: 'text' as const, found: true });
  const READY: FinanceExtractResponse = {
    status: 'ready',
    key: 'finance.invoice.extract',
    ref: REF,
    generatedAt: '2026-12-07T03:00:00.000Z',
    pages: 2,
    readPages: [1, 2],
    documents: [
      {
        kind: 'vat-invoice',
        fields: {
          invoiceNo: text('0000123'),
          invoiceDate: text('01/12/2026'),
          sellerName: text('Công ty TNHH Vận tải An Phát'),
          sellerTaxCode: text('0101234567'),
          itemsSummary: text('Cước vận chuyển tháng 11'),
          amountBeforeTax: text('1.000.000'),
          vatRate: text('8%'),
          vatAmount: text('80.000'),
          totalPayment: text('1.080.000', 2),
        },
      },
    ],
  };
  const pdf = (name = 'hoa-don.pdf') => new File(['%PDF-1.7'], name, { type: 'application/pdf' });
  const reply = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
  /** Các câu trả lời lần lượt của Trợ lý; câu cuối lặp lại. */
  const answer = (...replies: unknown[]) =>
    assistantFetch.mockImplementation(async () => reply(replies.length > 1 ? replies.shift() : replies[0]));
  const attach = (...files: File[]) => fireEvent.change(screen.getByLabelText('Chọn tệp đính kèm'), { target: { files } });
  const open = async (kind: 'PAYMENT' | 'RECEIPT' = 'PAYMENT') => {
    mockPathname = kind === 'PAYMENT' ? '/modules/finance/payments/new' : '/modules/finance/receipts/new';
    render(<VoucherFormScreen kind={kind} />);
    await screen.findByDisplayValue('NHAP_PT_2610_0005');
  };
  const sentPaths = () => assistantFetch.mock.calls.map(([path]) => path);

  beforeEach(() => {
    mockAssistantEnabled = true;
    answer({ status: 'pending', retryAfterMs: 1, ref: REF }, READY);
  });

  it('thả PDF: gửi /upload rồi hỏi lại bằng ref, điền ô trống; ngày chi, lý do, tài khoản giữ nguyên', async () => {
    await open();
    attach(pdf());
    await waitFor(() => expect(screen.getByText('Đã đọc')).toBeTruthy());
    expect(sentPaths()).toEqual([
      '/api/assistant/v1/extracts/finance.invoice.extract/upload',
      '/api/assistant/v1/extracts/finance.invoice.extract',
    ]);
    expect(JSON.parse(String(assistantFetch.mock.calls[1][1]?.body))).toEqual({ ref: REF });

    expect((screen.getByPlaceholderText('Nội dung chi') as HTMLInputElement).value).toBe('Cước vận chuyển tháng 11');
    expect((screen.getByLabelText('Người nhận tiền') as HTMLInputElement).value).toBe('Công ty TNHH Vận tải An Phát');
    expect((screen.getByLabelText('Diễn giải dòng 1') as HTMLInputElement).value).toBe('Cước vận chuyển tháng 11');
    expect(screen.getByTestId('voucher-total').textContent).toBe('1.080.000');
    expect((screen.getByLabelText(/^Bao gồm thuế/) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Thuế suất (%)') as HTMLInputElement).value).toBe('8');
    expect((screen.getByLabelText('Số hoá đơn 1') as HTMLInputElement).value).toBe('0000123');
    expect(screen.getByLabelText('Số hoá đơn 1').closest('[hidden]')).toBeNull(); // khối Hoá đơn tự mở
    expect(screen.getAllByTitle(/^Trợ lý · hoa-don\.pdf · trang 2: «… 1\.080\.000 …»$/).length).toBe(1); // dòng chi tiết
    expect(screen.getAllByTitle(/^Trợ lý · hoa-don\.pdf · trang 1: «… 0000123 …»$/).length).toBe(1); // hoá đơn
    expect(screen.getAllByTitle(/^Trợ lý · /).length).toBe(5); // nội dung, người nhận, thuế suất, dòng, hoá đơn

    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    await waitFor(() => expect(postMock).toHaveBeenCalled());
    expect(postMock.mock.calls[0][1]).toMatchObject({
      voucherDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      reasonId: null,
      accountId: null,
      allocation: null,
      content: 'Cước vận chuyển tháng 11',
      counterpartyName: 'Công ty TNHH Vận tải An Phát',
      taxIncluded: true,
      taxRate: 8,
      lines: [{ description: 'Cước vận chuyển tháng 11', quantity: 1, unitAmount: 1_080_000, total: 1_080_000 }],
      invoices: [{ invoiceNo: '0000123', invoiceDate: '2026-12-01', taxCode: '0101234567', amount: 1_080_000 }],
    });
    expect((postMock.mock.calls[0][1] as { voucherDate: string }).voucherDate).not.toBe('2026-12-01');
  });

  it('ô đã gõ trước khi kết quả về giữ nguyên; người dùng sửa ô thì mất dấu Trợ lý', async () => {
    let release: (value: Response) => void = () => undefined;
    assistantFetch.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
    await open();
    attach(pdf());
    await waitFor(() => expect(screen.getByText('Đang đọc')).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText('Nội dung chi'), { target: { value: 'Chi cước xe' } });
    fireEvent.change(screen.getByLabelText('Số tiền dòng 1'), { target: { value: '50000' } });
    await act(async () => release(reply(READY)));
    await waitFor(() => expect(screen.getByText('Đã đọc')).toBeTruthy());
    expect((screen.getByPlaceholderText('Nội dung chi') as HTMLInputElement).value).toBe('Chi cước xe');
    expect(screen.getByTestId('voucher-total').textContent).toBe('50.000');
    expect((screen.getByLabelText('Người nhận tiền') as HTMLInputElement).value).toBe('Công ty TNHH Vận tải An Phát');
    expect((screen.getByLabelText('Số hoá đơn 1') as HTMLInputElement).value).toBe('0000123');

    expect(screen.getAllByTitle(/^Trợ lý · hoa-don\.pdf/).length).toBe(3); // người nhận, thuế suất, hoá đơn
    fireEvent.change(screen.getByLabelText('Người nhận tiền'), { target: { value: 'Anh Bình' } });
    expect(screen.getAllByTitle(/^Trợ lý · hoa-don\.pdf/).length).toBe(2);
  });

  it('gỡ tệp: bỏ dấu của tệp, giữ giá trị đã điền', async () => {
    await open();
    attach(pdf());
    await waitFor(() => expect(screen.getByText('Đã đọc')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ hoa-don.pdf' }));
    expect(screen.queryAllByTitle(/^Trợ lý · /)).toEqual([]);
    expect((screen.getByPlaceholderText('Nội dung chi') as HTMLInputElement).value).toBe('Cước vận chuyển tháng 11');
    expect(screen.getByTestId('voucher-total').textContent).toBe('1.080.000');
  });

  it('hai PDF, hai hoá đơn khác nhau: đọc lần lượt, dòng chi tiết thay bằng dòng của cả hai, tổng là tổng hai hoá đơn', async () => {
    const second: FinanceExtractResponse = {
      ...READY,
      ref: 'c'.repeat(64),
      documents: [
        {
          kind: 'vat-invoice',
          fields: {
            invoiceNo: text('0000456'),
            invoiceDate: text('02/12/2026'),
            sellerName: text('Công ty TNHH Vận tải An Phát'),
            sellerTaxCode: text('0101234567'),
            itemsSummary: text('Phí bốc xếp'),
            vatRate: text('8%'),
            totalPayment: text('540.000'),
          },
        },
      ],
    };
    answer(READY, second);
    await open();
    attach(pdf('1.pdf'), pdf('2.pdf'));
    await waitFor(() => expect(screen.getAllByText('Đã đọc')).toHaveLength(2));
    expect(assistantFetch).toHaveBeenCalledTimes(2);
    expect(assistantFetch.mock.calls.map(([, init]) => ((init?.body as FormData).get('file') as File).name)).toEqual(['1.pdf', '2.pdf']);
    expect((screen.getByLabelText('Diễn giải dòng 1') as HTMLInputElement).value).toBe('Cước vận chuyển tháng 11');
    expect((screen.getByLabelText('Diễn giải dòng 2') as HTMLInputElement).value).toBe('Phí bốc xếp');
    expect(screen.getByTestId('voucher-total').textContent).toBe('1.620.000');
    expect((screen.getByLabelText('Số hoá đơn 1') as HTMLInputElement).value).toBe('0000123');
    expect((screen.getByLabelText('Số hoá đơn 2') as HTMLInputElement).value).toBe('0000456');
    expect(screen.queryByLabelText('Số hoá đơn 3')).toBeNull();
    expect((screen.getByLabelText('Người nhận tiền') as HTMLInputElement).value).toBe('Công ty TNHH Vận tải An Phát');
    expect((screen.getByPlaceholderText('Nội dung chi') as HTMLInputElement).value).toBe('Cước vận chuyển tháng 11');
  });

  /** Lượt gửi tệp giữ lại tới khi test cho trả lời; mỗi lượt kèm tín hiệu huỷ của nó. */
  function holdUploads() {
    const held: { resolve: (value: Response) => void; signal?: AbortSignal | null; name: string }[] = [];
    assistantFetch.mockImplementation(
      (_path, init) =>
        new Promise<Response>((resolve) =>
          held.push({ resolve, signal: init?.signal, name: ((init?.body as FormData).get('file') as File).name }),
        ),
    );
    return held;
  }
  const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

  it('đọc lần lượt: tệp sau chỉ gửi khi tệp trước đã có kết quả', async () => {
    const held = holdUploads();
    await open();
    attach(pdf('1.pdf'), pdf('2.pdf'));
    await waitFor(() => expect(held).toHaveLength(1));
    await settle();
    expect(held.map((item) => item.name)).toEqual(['1.pdf']);
    await act(async () => held[0].resolve(reply({ status: 'skipped', reason: 'empty' })));
    await waitFor(() => expect(held).toHaveLength(2));
    expect(held[1].name).toBe('2.pdf');
  });

  it('thả tệp thứ hai lúc tệp đầu đang đọc: chờ tệp đầu xong mới gửi', async () => {
    const held = holdUploads();
    await open();
    attach(pdf('1.pdf'));
    await waitFor(() => expect(held).toHaveLength(1));
    attach(pdf('2.pdf'));
    await settle();
    expect(held.map((item) => item.name)).toEqual(['1.pdf']);
    await act(async () => held[0].resolve(reply({ status: 'unavailable' })));
    await waitFor(() => expect(held).toHaveLength(2));
    expect(held[1].name).toBe('2.pdf');
  });

  it('Lưu lỗi khi đang đọc: tệp còn chờ được đọc lại và điền form', async () => {
    const held = holdUploads();
    postMock.mockRejectedValueOnce(new Error('Mất kết nối'));
    await open();
    attach(pdf());
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    expect(held[0].signal?.aborted).toBe(true);
    await waitFor(() => expect(held).toHaveLength(2));
    expect(held[1].name).toBe('hoa-don.pdf');
    await act(async () => held[1].resolve(reply(READY)));
    await waitFor(() => expect(screen.getByText('Đã đọc')).toBeTruthy());
    expect((screen.getByPlaceholderText('Nội dung chi') as HTMLInputElement).value).toBe('Cước vận chuyển tháng 11');
  });

  it('gỡ tệp đang đọc: huỷ yêu cầu, kết quả về sau không điền; tệp kế tiếp được đọc', async () => {
    const held = holdUploads();
    await open();
    attach(pdf('1.pdf'), pdf('2.pdf'));
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ 1.pdf' }));
    expect(held[0].signal?.aborted).toBe(true);
    await act(async () => held[0].resolve(reply(READY)));
    await waitFor(() => expect(held).toHaveLength(2));
    expect((screen.getByPlaceholderText('Nội dung chi') as HTMLInputElement).value).toBe('');
    expect(screen.queryByText('Đã đọc')).toBeNull();
  });

  it('rời form khi đang đọc: huỷ yêu cầu', async () => {
    const held = holdUploads();
    await open();
    attach(pdf());
    await waitFor(() => expect(held).toHaveLength(1));
    cleanup();
    expect(held[0].signal?.aborted).toBe(true);
  });

  it('bấm Lưu khi đang đọc: dừng đọc, kết quả về sau không điền vào form đã lưu', async () => {
    const held = holdUploads();
    await open();
    attach(pdf());
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Gửi duyệt' }));
    expect(held[0].signal?.aborted).toBe(true);
    await waitFor(() => expect(postMock).toHaveBeenCalled());
    await act(async () => held[0].resolve(reply(READY)));
    await settle();
    expect((postMock.mock.calls[0][1] as { content: string }).content).toBe('');
    expect((screen.getByPlaceholderText('Nội dung chi') as HTMLInputElement).value).toBe('');
  });

  it('gỡ tệp đã đọc thì chứng từ của tệp đó không còn dùng cho lần đọc sau', async () => {
    const second: FinanceExtractResponse = {
      ...READY,
      documents: [{ kind: 'vat-invoice', fields: { invoiceNo: text('456'), itemsSummary: text('Phí bốc xếp'), totalPayment: text('540.000') } }],
    };
    answer(READY, second);
    await open();
    attach(pdf('1.pdf'));
    await waitFor(() => expect(screen.getByText('Đã đọc')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ 1.pdf' }));
    fireEvent.change(screen.getByPlaceholderText('Nội dung chi'), { target: { value: '' } });
    attach(pdf('2.pdf'));
    await waitFor(() => expect(screen.getByText('Đã đọc')).toBeTruthy());
    expect((screen.getByPlaceholderText('Nội dung chi') as HTMLInputElement).value).toBe('Phí bốc xếp');
  });

  it('tệp đúng 10 MB được đọc; quá 10 MB bị từ chối ngay, không gửi Trợ lý', async () => {
    answer({ status: 'skipped', reason: 'empty' });
    await open();
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'qua-lon.pdf', { type: 'application/pdf' });
    attach(big);
    expect(screen.getByText(/qua-lon\.pdf: vượt quá 10 MB/)).toBeTruthy();
    await settle();
    expect(assistantFetch).not.toHaveBeenCalled();
    attach(new File([new Uint8Array(10 * 1024 * 1024)], 'vua-du.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(assistantFetch).toHaveBeenCalledTimes(1));
  });

  it('form trong khung chat Trợ lý: không đọc', async () => {
    mockPathname = '/modules/finance/payments/new';
    render(<VoucherFormScreen kind="PAYMENT" assistant={{ drafts: [{ content: 'Chi theo chat' }], report: jest.fn() }} />);
    await screen.findByDisplayValue('Chi theo chat');
    attach(pdf());
    await settle();
    expect(assistantFetch).not.toHaveBeenCalled();
  });

  const stored = (over: Record<string, unknown>) =>
    ({
      id: 'v9',
      kind: 'PAYMENT',
      code: 'NHAP_PC_0009',
      voucherDate: '2026-10-14',
      postingDate: '2026-10-14',
      content: 'Chi',
      reasonId: null,
      accountId: null,
      counterpartyGroupId: null,
      allocation: null,
      taxIncluded: false,
      taxRate: 0,
      note: null,
      revision: 1,
      approvalMode: 'DIRECT',
      lines: [{ id: 'l1', lineNo: 1, description: 'Chi', quantity: 1, unitAmount: 1000, total: 1000 }],
      invoices: [],
      relatedProjects: [],
      attachments: [],
      source: null,
      permissions: { canEdit: true, sourced: { canEditSourced: false } },
      ...over,
    }) as unknown as FinanceVoucher;
  const openStored = (voucher: FinanceVoucher) => {
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (path: string) => (path === '/vouchers/v9' ? (voucher as never) : (base?.(path) as never)));
    mockPathname = '/modules/finance/payments/v9/edit';
    render(<VoucherFormScreen kind="PAYMENT" id="v9" />);
  };

  it('phiếu có nguồn (từ hồ sơ quy trình): không đọc', async () => {
    openStored(
      stored({
        approvalMode: 'INHERITED',
        source: { sourceModule: 'procedure-engine', instanceId: 'i9', instanceCode: 'PR-0009', lockedFields: [] },
        permissions: { canEdit: false, sourced: { canEditSourced: true } },
      }),
    );
    await screen.findByRole('note');
    attach(pdf());
    await settle();
    expect(assistantFetch).not.toHaveBeenCalled();
  });

  it('phiếu nháp tự lập đang sửa: tệp mới vẫn được đọc; phiếu khoá thì không có chỗ đính kèm', async () => {
    openStored(stored({}));
    await screen.findByDisplayValue('NHAP_PC_0009');
    attach(pdf());
    await waitFor(() => expect(assistantFetch).toHaveBeenCalled());
    cleanup();
    assistantFetch.mockClear();
    openStored(stored({ permissions: { canEdit: false, sourced: { canEditSourced: false } } }));
    await screen.findByText(/không còn sửa được/);
    expect(screen.queryByLabelText('Chọn tệp đính kèm')).toBeNull();
    expect(assistantFetch).not.toHaveBeenCalled();
  });

  it('Trợ lý tắt: không gửi tệp, không hiện gì', async () => {
    mockAssistantEnabled = false;
    await open();
    attach(pdf());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(assistantFetch).not.toHaveBeenCalled();
    expect(screen.queryByText('Đang đọc')).toBeNull();
    expect(screen.getByText('Sẽ tải lên khi lưu')).toBeTruthy();
  });

  it('phiếu thu, tệp Word: không đọc', async () => {
    await open('RECEIPT');
    attach(pdf());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(assistantFetch).not.toHaveBeenCalled();
  });

  it('chỉ đọc tệp PDF, ảnh; tối đa 3 tệp mỗi lần mở form, lần lượt từng tệp', async () => {
    answer({ status: 'skipped', reason: 'empty' });
    await open();
    attach(new File(['x'], 'bang-ke.docx'), pdf('1.pdf'), pdf('2.png'), pdf('3.jpg'), pdf('4.webp'));
    await waitFor(() => expect(assistantFetch).toHaveBeenCalledTimes(3));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(assistantFetch).toHaveBeenCalledTimes(3);
    const names = assistantFetch.mock.calls.map(([, init]) => ((init?.body as FormData).get('file') as File).name);
    expect(names).toEqual(['1.pdf', '2.png', '3.jpg']);
    // skipped: không hiện trạng thái đọc.
    expect(screen.queryByText('Đã đọc')).toBeNull();
    expect(screen.queryByText('Đang đọc')).toBeNull();
  });

  it('Trợ lý lỗi (unavailable): im lặng, form như cũ', async () => {
    answer({ status: 'unavailable' });
    await open();
    attach(pdf());
    await waitFor(() => expect(assistantFetch).toHaveBeenCalledTimes(1));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.queryByText('Đã đọc')).toBeNull();
    expect(screen.queryByText('Đang đọc')).toBeNull();
    expect((screen.getByPlaceholderText('Nội dung chi') as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
