/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, type ContractDetail as ContractDetailData, type ContractLine } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { todayLocalIso } from '../components/dates';
import { CrmDataProvider } from '../crm-context';
import * as api from '../crm-api';
import { ContractDetail } from './contract-detail';

jest.mock('../crm-api', () => ({
  getContract: jest.fn(),
  updateContract: jest.fn(),
  contractAction: jest.fn(),
  savePaymentTerms: jest.fn(),
  triggerPaymentTerm: jest.fn(),
  submitObjectApproval: jest.fn(),
  withdrawObjectApproval: jest.fn(),
  loadObjectApprovalProgress: jest.fn().mockResolvedValue(null),
  listCustomers: jest.fn(),
  listQuotes: jest.fn(),
  errorMessage: (cause: { message?: string }, fallback: string) => cause?.message || fallback,
  listGroups: jest.fn().mockResolvedValue([]),
  listKinds: jest.fn().mockResolvedValue([]),
  listPeople: jest.fn().mockResolvedValue([]),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { success: jest.fn(), error: jest.fn() },
}));

// Hộp chọn vật tư thay bằng nút trả về sẵn một mặt hàng; ghi lại giá trị điền sẵn.
const mockPicker = jest.fn();
jest.mock('../components/material-picker', () => ({
  MaterialPickerDialog: (props: { title: string; initial?: unknown; onPick: (picked: unknown) => Promise<void> }) => {
    mockPicker(props);
    return (
      <div role="dialog" aria-label={props.title}>
        <button
          type="button"
          onClick={() => void props.onPick({ material: { id: 'm-new', code: 'VT-MOI', unit: 'Cái', kind: 'STOCK' }, quantity: 5, unitPrice: 2_000_000, vatRate: 8, overrideVatRate: null })}
        >
          Chọn VT-MOI
        </button>
      </div>
    );
  },
}));

const mocked = api as jest.Mocked<typeof api>;

const line = (extra: Partial<ContractLine>): ContractLine => ({
  id: 'l-1',
  lineNo: 1,
  materialId: 'm-1',
  materialCode: 'QA-KHO-CAP',
  materialName: 'Cáp đồng',
  unit: 'Cái',
  materialKind: 'STOCK',
  quantity: 10,
  unitPrice: 1_000_000,
  vatRate: 8,
  discountPercent: 0,
  lineAmount: 10_000_000,
  note: null,
  ...extra,
});

function contract(extra: Partial<ContractDetailData> = {}): ContractDetailData {
  return {
    id: 'k-1',
    code: 'HD2600010',
    type: 'SALE',
    title: 'Hợp đồng Cáp đồng dự án A',
    customerId: 'c-1',
    customerCode: 'KH001',
    customerName: 'Công ty A',
    status: 'DRAFT',
    validFrom: '2026-11-01',
    validTo: null,
    value: 11_880_000,
    ownerUserId: 'u-1',
    quoteId: null,
    quoteCode: null,
    quoteName: null,
    updatedAt: '',
    signedDate: null,
    warrantyMonths: null,
    warehouseCode: null,
    note: null,
    revision: 2,
    lines: [line({})],
    paymentTerms: [],
    reservation: null,
    orders: [{ id: 'o-1', code: 'DH2600001', status: 'DRAFT', totalAmount: 4_000_000, orderDate: '2026-11-02' }],
    history: [],
    createdAt: '',
    ...extra,
  };
}

function renderDetail(detail: ContractDetailData) {
  mocked.getContract.mockResolvedValue(detail);
  render(
    <CrmDataProvider capabilities={{ ...CRM_NO_CAPABILITIES, canWriteContract: true }}>
      <ContractDetail contractId={detail.id} onBack={jest.fn()} onOpenCustomer={jest.fn()} onOpenOrder={jest.fn()} onOpenQuote={jest.fn()} />
    </CrmDataProvider>,
  );
}

describe('Chi tiết hợp đồng', () => {
  // antd Table cần ResizeObserver, matchMedia và getComputedStyle một tham số; jsdom thiếu.
  beforeAll(() => {
    Element.prototype.scrollIntoView = jest.fn();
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
    const original = window.getComputedStyle.bind(window);
    window.getComputedStyle = ((element: Element) => original(element)) as typeof window.getComputedStyle;
  });

  beforeEach(() => jest.clearAllMocks());

  it('hợp đồng lập từ báo giá: mặt hàng chỉ xem, theo báo giá đã chốt, có số lượng đã báo', async () => {
    renderDetail(contract({ quoteId: 'q-1', quoteCode: 'BG2600029', quoteName: 'Cáp đồng dự án A' }));
    const panel = await screen.findByRole('tabpanel', { name: 'Mặt hàng & giá khung' });
    expect(within(panel).getByText(/Mặt hàng theo báo giá Cáp đồng dự án A đã chốt với khách\./)).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Mở báo giá gốc' })).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: /Thêm dòng/ })).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Bỏ dòng' })).toBeNull();
    expect(within(panel).getByText('10 Cái')).toBeTruthy();
    // Sửa thông tin hợp đồng Nháp vẫn được.
    expect(screen.getByRole('button', { name: 'Sửa thông tin' })).toBeTruthy();
  });

  it('hợp đồng lập riêng: thêm, bỏ dòng được; số lượng trống hiện gạch; không có kho giữ hàng', async () => {
    renderDetail(contract({ lines: [line({ quantity: null, lineAmount: null })] }));
    const panel = await screen.findByRole('tabpanel', { name: 'Mặt hàng & giá khung' });
    expect(within(panel).getByRole('button', { name: /Thêm dòng/ })).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Bỏ dòng' })).toBeTruthy();
    expect(within(panel).getByText(/Số lượng không bắt buộc/)).toBeTruthy();
    expect(screen.queryByText(/Kho giữ hàng/)).toBeNull();
    expect(screen.queryByText(/giữ ở Kho khi xác nhận/)).toBeNull();
  });

  it('xác nhận hợp đồng Nháp: hộp hỏi ngày ký, điền sẵn hôm nay, gửi kèm ngày ký khi xác nhận', async () => {
    mocked.contractAction.mockResolvedValue(contract({ status: 'ACTIVE' }));
    renderDetail(contract());
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận hợp đồng' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xác nhận hợp đồng' });
    expect(within(dialog).getByLabelText('Ngày ký')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
    await waitFor(() => expect(mocked.contractAction).toHaveBeenCalledWith('k-1', 'confirm', { revision: 2, signedDate: todayLocalIso() }));
  });

  it('có luồng duyệt Hoạt động: ẩn Xác nhận, hiện Trình duyệt; sau khi duyệt xong mới Xác nhận được', async () => {
    const approval = { required: true, status: 'NONE', flowName: 'Duyệt hợp đồng', reason: null, instanceId: null, instanceCode: null, submittedAt: null, decidedAt: null, canSubmit: true } as const;
    mocked.submitObjectApproval.mockResolvedValue(contract({ approval: { ...approval, status: 'PENDING', canSubmit: false, instanceId: 'i1', instanceCode: 'PR-1' } }));
    renderDetail(contract({ approval }));
    expect(await screen.findByText(/Cần trình duyệt trước khi xác nhận hợp đồng/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Xác nhận hợp đồng' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Trình duyệt' }));
    await waitFor(() => expect(mocked.submitObjectApproval).toHaveBeenCalledWith('CONTRACT', 'k-1'));
    expect(await screen.findByText(/Chờ duyệt: hợp đồng đang được duyệt/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Xác nhận hợp đồng' })).toBeNull();
  });

  it('luồng đã duyệt xong: nút Xác nhận hợp đồng trở lại', async () => {
    renderDetail(contract({ approval: { required: true, status: 'APPROVED', flowName: 'Duyệt hợp đồng', reason: null, instanceId: 'i1', instanceCode: 'PR-1', submittedAt: null, decidedAt: null, canSubmit: false } }));
    expect(await screen.findByRole('button', { name: 'Xác nhận hợp đồng' })).toBeTruthy();
    expect(screen.getByText(/Đã duyệt theo quy trình/)).toBeTruthy();
  });

  it('thẻ thông tin và tóm tắt giá trị: đã lên đơn, còn lại, thanh toán theo từng đơn xuất kho', async () => {
    renderDetail(contract({ signedDate: '2026-11-03', warrantyMonths: 12 }));
    const info = await screen.findByRole('region', { name: 'Thông tin hợp đồng' });
    expect(within(info).getByText('Hợp đồng mua bán')).toBeTruthy();
    expect(within(info).getByText('03/11/2026')).toBeTruthy();
    expect(within(info).getByText('12 tháng')).toBeTruthy();
    expect(within(info).getByText('Lập riêng')).toBeTruthy();
    const totals = screen.getByLabelText('Tóm tắt giá trị hợp đồng');
    expect(within(totals).getByText('Đã lên đơn bán (1)')).toBeTruthy();
    expect(within(totals).getByText('Còn lại chưa lên đơn')).toBeTruthy();
    expect(within(totals).getByText('theo từng đơn xuất kho')).toBeTruthy();
    expect(screen.queryByText(/Tổng các đợt thanh toán/)).toBeNull();
  });

  describe('dòng dùng vật tư đã bị xoá khỏi Kho', () => {
    const gone = (extra: Partial<ContractLine> = {}) =>
      line({ id: 'l-2', lineNo: 2, materialId: 'm-gone', materialCode: 'DV-TT-0010', materialName: 'Dịch vụ cũ', materialMissing: true, ...extra });

    it('hợp đồng Nháp lập riêng: cảnh báo, nhãn đỏ và nút đổi chỉ ở dòng hỏng; đổi vật tư gửi cả hợp đồng với dòng mới', async () => {
      mocked.updateContract.mockResolvedValue(contract({ revision: 3 }));
      renderDetail(contract({ lines: [line({}), gone({ quantity: 2, unitPrice: 500_000, vatRate: 10 })] }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Có 1 dòng dùng vật tư đã bị xoá khỏi Kho.');
      expect(alert.textContent).toContain('Chọn vật tư thay thế hoặc xoá dòng.');
      expect(alert.textContent).toContain('Dòng 2: DV-TT-0010');
      const panel = await screen.findByRole('tabpanel', { name: 'Mặt hàng & giá khung' });
      expect(within(panel).getAllByText('Vật tư không còn trong Kho')).toHaveLength(1);
      fireEvent.click(within(panel).getByRole('button', { name: 'Đổi vật tư' }));
      expect(mockPicker.mock.calls.at(-1)?.[0].initial).toMatchObject({ quantity: 2, price: 500_000, vat: 10 });
      fireEvent.click(screen.getByRole('button', { name: 'Chọn VT-MOI' }));
      await waitFor(() => expect(mocked.updateContract).toHaveBeenCalledTimes(1));
      const [id, body] = mocked.updateContract.mock.calls[0];
      expect(id).toBe('k-1');
      expect(body.lines).toHaveLength(2);
      expect(body.lines?.[0]).toMatchObject({ materialId: 'm-1' });
      expect(body.lines?.[1]).toMatchObject({ materialId: 'm-new', quantity: 5, unitPrice: 2_000_000, vatRate: 8 });
    });

    it('hợp đồng Hiệu lực: chỉ cảnh báo kèm hướng xử lý, không có nút đổi', async () => {
      renderDetail(contract({ status: 'ACTIVE', lines: [gone()] }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Hợp đồng đã hiệu lực nên không sửa dòng được');
      expect(alert.textContent).toContain('huỷ hợp đồng rồi lập hợp đồng mới');
      expect(screen.queryByRole('button', { name: 'Đổi vật tư' })).toBeNull();
      expect(screen.getAllByText('Vật tư không còn trong Kho').length).toBeGreaterThan(0);
    });

    it('hợp đồng lập từ báo giá (khoá dòng): chỉ cảnh báo, không có nút đổi', async () => {
      renderDetail(contract({ quoteId: 'q-1', quoteCode: 'BG1', quoteName: 'BG', lines: [gone()] }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Hợp đồng lập từ báo giá giữ đúng dòng của báo giá');
      expect(screen.queryByRole('button', { name: 'Đổi vật tư' })).toBeNull();
    });

    it('hợp đồng không có dòng hỏng: không có cảnh báo', async () => {
      renderDetail(contract());
      await screen.findByRole('tabpanel', { name: 'Mặt hàng & giá khung' });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText('Vật tư không còn trong Kho')).toBeNull();
    });
  });
});
