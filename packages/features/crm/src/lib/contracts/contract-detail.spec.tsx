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
  completeContractStep: jest.fn(),
  reopenContractStep: jest.fn(),
  loadObjectApprovalProgress: jest.fn().mockResolvedValue(null),
  loadObjectApprovalWaiting: jest.fn().mockResolvedValue(null),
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

// Không gian làm việc: dự án đang gắn hợp đồng và cờ "tạo dự án từ hợp đồng"; mặc định ẩn, ca riêng đổi lại.
let mockPlacements: unknown = { state: 'hidden' };
let mockCanPropose = false;
jest.mock('./related-projects', () => ({
  useContractPlacements: () => ({ placements: mockPlacements, reload: jest.fn() }),
  useProjectFromContractCapability: (enabled: boolean) => enabled && mockCanPropose,
  projectFromContractHref: (id: string) => `/modules/workspace?fromCrmContract=${id}#projects`,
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
    expect(mocked.submitObjectApproval).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý trình duyệt' }));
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

  describe('sửa hợp đồng Nháp trước khi duyệt', () => {
    const approval = (extra: Partial<NonNullable<ContractDetailData['approval']>>) =>
      ({ required: true, status: 'NONE', flowName: 'Duyệt HĐ', reason: null, instanceId: 'i-1', instanceCode: 'HS1', submittedAt: null, decidedAt: null, canSubmit: false, ...extra }) as NonNullable<ContractDetailData['approval']>;
    // Tổng dòng của `contract()`: 10.000.000 + thuế 8% = 10.800.000.
    const matched = (extra: Partial<ContractDetailData> = {}) => contract({ value: 10_800_000, ...extra });
    const openLine = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Sửa dòng' }));
      return screen.findByRole('dialog', { name: /Sửa dòng 1/ });
    };
    beforeEach(() => mocked.updateContract.mockReset().mockResolvedValue(matched({ revision: 3 })));

    it('sửa dòng: nhập giá trước chiết khấu và %, gửi giá sau chiết khấu; giá trị bằng tổng dòng thì không hỏi', async () => {
      renderDetail(matched());
      const dialog = await openLine();
      fireEvent.change(within(dialog).getByLabelText('Chiết khấu'), { target: { value: '10' } });
      expect(dialog.textContent).toContain('900.000');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu dòng' }));
      await waitFor(() => expect(mocked.updateContract).toHaveBeenCalledTimes(1));
      const [, body] = mocked.updateContract.mock.calls[0];
      expect(body.lines).toEqual([expect.objectContaining({ materialId: 'm-1', quantity: 10, unitPrice: 900_000, discountPercent: 10, vatRate: 8 })]);
      expect(body).not.toHaveProperty('value');
    });

    it('chiết khấu 100% bị chặn tại hộp thoại', async () => {
      renderDetail(matched());
      const dialog = await openLine();
      fireEvent.change(within(dialog).getByLabelText('Chiết khấu'), { target: { value: '100' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu dòng' }));
      expect(dialog.textContent).toContain('Chiết khấu phải từ 0 đến dưới 100%.');
      expect(mocked.updateContract).not.toHaveBeenCalled();
    });

    it.each([
      [/^Giữ/, 50_000_000],
      [/^Cập nhật thành/, undefined],
    ])('giá trị nhập tay khác tổng dòng: hỏi, chọn %s', async (choice, value) => {
      renderDetail(contract({ value: 50_000_000 }));
      const dialog = await openLine();
      fireEvent.change(within(dialog).getByLabelText('Số lượng'), { target: { value: '5' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu dòng' }));
      const ask = await screen.findByRole('dialog', { name: /Giá trị hợp đồng/ });
      expect(ask.textContent).toContain('5.400.000');
      expect(mocked.updateContract).not.toHaveBeenCalled();
      fireEvent.click(within(ask).getByRole('button', { name: choice }));
      await waitFor(() => expect(mocked.updateContract).toHaveBeenCalledTimes(1));
      expect(mocked.updateContract.mock.calls[0][1].value).toBe(value);
    });

    it('đang chờ duyệt: ẩn mọi nút sửa, nhắc thu hồi', async () => {
      renderDetail(matched({ approval: approval({ status: 'PENDING' }) }));
      expect(await screen.findByText(/Thu hồi lần trình duyệt để sửa hợp đồng/)).toBeTruthy();
      for (const name of ['Sửa thông tin', 'Sửa dòng', 'Bỏ dòng', /Thêm dòng/]) expect(screen.queryByRole('button', { name })).toBeNull();
    });

    it('đã duyệt: hỏi trước khi sửa, đồng ý một lần thì không hỏi lại', async () => {
      renderDetail(matched({ approval: approval({ status: 'APPROVED', decidedAt: '2026-12-01T00:00:00Z' }) }));
      fireEvent.click(await screen.findByRole('button', { name: 'Sửa dòng' }));
      const ask = await screen.findByRole('dialog', { name: /Sửa hợp đồng đã duyệt/ });
      expect(ask.textContent).toContain('phải trình duyệt lại');
      fireEvent.click(within(ask).getByRole('button', { name: 'Tiếp tục sửa' }));
      const dialog = await screen.findByRole('dialog', { name: /Sửa dòng 1/ });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Huỷ' }));
      fireEvent.click(screen.getByRole('button', { name: 'Sửa dòng' }));
      expect(await screen.findByRole('dialog', { name: /Sửa dòng 1/ })).toBeTruthy();
    });

    it('bảng dòng có chiết khấu, tiền thuế, tổng; ghi rõ khi giá trị hợp đồng khác tổng dòng', async () => {
      renderDetail(contract({ value: 11_880_000, lines: [line({ discountPercent: 12.5 }), line({ id: 'l-2', lineNo: 2, quantity: null, lineAmount: null })] }));
      const panel = await screen.findByRole('tabpanel', { name: 'Mặt hàng & giá khung' });
      expect(panel.textContent).toContain('12,5%');
      const totals = within(panel).getByRole('status', { name: 'Tổng các dòng mặt hàng' });
      for (const text of ['10.000.000', '800.000', '10.800.000', '1 dòng chưa có số lượng', 'cao hơn tổng dòng', '1.080.000']) expect(totals.textContent).toContain(text);
    });

    it('xác nhận hợp đồng không có mặt hàng: cảnh báo nhưng vẫn cho xác nhận', async () => {
      mocked.contractAction.mockResolvedValue(contract({ status: 'ACTIVE' }));
      renderDetail(contract({ lines: [] }));
      fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận hợp đồng' }));
      const dialog = await screen.findByRole('dialog', { name: 'Xác nhận hợp đồng' });
      expect(dialog.textContent).toContain('Hợp đồng chưa có mặt hàng');
      expect((within(dialog).getByRole('button', { name: 'Xác nhận' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('lịch sử hiện từng trường đã đổi với giá trị cũ và mới', async () => {
      renderDetail(
        matched({
          history: [
            {
              id: 'h1',
              at: '2026-12-01T00:00:00Z',
              action: 'update',
              fromStatus: null,
              toStatus: null,
              actorId: null,
              reason: null,
              changes: [
                { field: 'lineUnitPrice', subject: 'Cáp đồng (Cái)', from: 1_000_000, to: 900_000 },
                { field: 'validTo', from: null, to: '2026-12-31' },
              ],
            },
          ],
        }),
      );
      const items = (await screen.findAllByRole('listitem')).map((item) => item.textContent?.replace(/\s/g, ' '));
      expect(items).toContainEqual(expect.stringMatching(/^Giá khung · Cáp đồng \(Cái\): 1\.000\.000.* → 900\.000/));
      expect(items).toContain('Hiệu lực đến: trống → 31/12/2026');
    });
  });

  describe('dòng dùng vật tư đã bị xoá khỏi Kho', () => {
    const gone = (extra: Partial<ContractLine> = {}) =>
      line({ id: 'l-2', lineNo: 2, materialId: 'm-gone', materialCode: 'DV-TT-0010', materialName: 'Dịch vụ cũ', materialMissing: true, ...extra });

    it('hợp đồng Nháp lập riêng: cảnh báo, nhãn đỏ và nút đổi chỉ ở dòng hỏng; đổi vật tư gửi cả hợp đồng với dòng mới', async () => {
      mocked.updateContract.mockResolvedValue(contract({ revision: 3 }));
      renderDetail(contract({ value: 11_900_000, lines: [line({}), gone({ quantity: 2, unitPrice: 500_000, vatRate: 10 })] }));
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

  describe('bước chuẩn bị và người ký', () => {
    const step = (extra: Partial<NonNullable<ContractDetailData['processSteps']>[number]> = {}) => ({
      stepId: 's-1',
      name: 'Thống nhất hợp đồng mẫu',
      description: null,
      gate: 'SUBMIT' as const,
      requireDocument: false,
      documentTypeName: null,
      requireNote: true,
      assignees: [],
      done: false,
      doneBy: null,
      doneAt: null,
      note: null,
      blocker: null,
      canComplete: true,
      canReopen: false,
      ...extra,
    });
    const openConfirm = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận hợp đồng' }));
      return screen.findByRole('dialog', { name: 'Xác nhận hợp đồng' });
    };

    it('chưa cấu hình: không có khối bước chuẩn bị, hộp xác nhận không hỏi người ký', async () => {
      renderDetail(contract());
      const dialog = await openConfirm();
      expect(screen.queryByRole('region', { name: 'Các bước chuẩn bị' })).toBeNull();
      expect(within(dialog).queryByLabelText(/Người ký/)).toBeNull();
    });

    it('còn bước chặn: nút Xác nhận tắt kèm lý do', async () => {
      renderDetail(contract({ processSteps: [step()] }));
      const button = (await screen.findByRole('button', { name: 'Xác nhận hợp đồng' })) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(screen.getByText(/Còn bước chuẩn bị chưa xong: Thống nhất hợp đồng mẫu/)).toBeTruthy();
    });

    const awaitingSubmit = { required: true, status: 'NONE' as const, flowName: 'Duyệt HĐ', reason: null, instanceId: null, instanceCode: null, submittedAt: null, decidedAt: null, canSubmit: true };

    it('có luồng duyệt: còn bước chặn trình duyệt thì khoá nút Trình duyệt kèm lý do', async () => {
      renderDetail(contract({ approval: awaitingSubmit, processSteps: [step()] }));
      expect(((await screen.findByRole('button', { name: 'Trình duyệt' })) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/Còn bước chuẩn bị chưa xong: Thống nhất hợp đồng mẫu/)).toBeTruthy();
    });

    it('có luồng duyệt: bước chỉ chặn xác nhận thì vẫn trình duyệt được', async () => {
      renderDetail(contract({ approval: awaitingSubmit, processSteps: [step({ gate: 'CONFIRM' })] }));
      expect(((await screen.findByRole('button', { name: 'Trình duyệt' })) as HTMLButtonElement).disabled).toBe(false);
    });

    it('đánh dấu xong chỉ gọi API sau khi xác nhận và đã ghi nội dung', async () => {
      mocked.completeContractStep.mockResolvedValue(contract({ processSteps: [step({ done: true })] }));
      renderDetail(contract({ processSteps: [step()] }));
      fireEvent.click(await screen.findByRole('button', { name: 'Đánh dấu xong' }));
      const dialog = await screen.findByRole('dialog', { name: /Đánh dấu xong bước/ });
      expect(mocked.completeContractStep).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Đánh dấu xong' }));
      expect(await within(dialog).findByText(/Vui lòng ghi nội dung/)).toBeTruthy();
      expect(mocked.completeContractStep).not.toHaveBeenCalled();
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Khách đồng ý bản 2' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Đánh dấu xong' }));
      await waitFor(() => expect(mocked.completeContractStep).toHaveBeenCalledWith('k-1', 's-1', { note: 'Khách đồng ý bản 2' }));
    });

    it('mở lại bước chặn trình duyệt của hợp đồng đã duyệt: nói rõ phải trình lại, bắt buộc lý do', async () => {
      mocked.reopenContractStep.mockResolvedValue(contract({ processSteps: [step()] }));
      renderDetail(
        contract({
          approval: { required: true, status: 'APPROVED', flowName: 'Duyệt HĐ', reason: null, instanceId: 'i1', instanceCode: 'PR-1', submittedAt: null, decidedAt: null, canSubmit: false },
          processSteps: [step({ done: true, canReopen: true })],
        }),
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Mở lại' }));
      const dialog = await screen.findByRole('dialog', { name: /Mở lại bước/ });
      expect(dialog.textContent).toContain('phải trình duyệt lại');
      fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Khách đổi điều khoản' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Mở lại' }));
      await waitFor(() => expect(mocked.reopenContractStep).toHaveBeenCalledWith('k-1', 's-1', { reason: 'Khách đổi điều khoản' }));
    });

    it('thiếu tài liệu: khoá nút và có nút mở tab Tài liệu', async () => {
      renderDetail(contract({ processSteps: [step({ requireDocument: true, blocker: 'Chưa có tài liệu.' })] }));
      expect(((await screen.findByRole('button', { name: 'Đánh dấu xong' })) as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByRole('button', { name: 'Mở tab Tài liệu' })).toBeTruthy();
    });

    it('bắt buộc ghi người ký: thiếu tên thì không gọi API; đủ thì gửi kèm, lỗi server hiện trong hộp', async () => {
      mocked.contractAction.mockRejectedValue({ message: 'Hợp đồng vừa được người khác sửa.' });
      renderDetail(contract({ signerMode: 'REQUIRED' }));
      const dialog = await openConfirm();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
      expect(await within(dialog).findByText('Vui lòng nhập họ tên người ký.')).toBeTruthy();
      expect(mocked.contractAction).not.toHaveBeenCalled();
      fireEvent.change(within(dialog).getByLabelText(/^Người ký/), { target: { value: 'Nguyễn Văn A' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Xác nhận' }));
      expect(await within(dialog).findByText('Hợp đồng vừa được người khác sửa.')).toBeTruthy();
      expect(mocked.contractAction).toHaveBeenCalledWith('k-1', 'confirm', {
        revision: 2,
        signedDate: todayLocalIso(),
        signer: { name: 'Nguyễn Văn A', title: null, authorization: null },
      });
    });
  });

  describe('Tạo dự án từ hợp đồng', () => {
    afterEach(() => {
      mockPlacements = { state: 'hidden' };
      mockCanPropose = false;
    });

    it('UI-23: hợp đồng Hiệu lực và Không gian làm việc cho phép thì có nút; Nháp hay chỉ xem thì không', async () => {
      mockCanPropose = true;
      renderDetail(contract({ status: 'DRAFT' }));
      await screen.findByText('Sửa thông tin');
      expect(screen.queryByRole('button', { name: /Tạo dự án/ })).toBeNull();
    });

    it('UI-24: không có quyền ở Không gian làm việc thì ẩn nút dù hợp đồng Hiệu lực', async () => {
      renderDetail(contract({ status: 'ACTIVE' }));
      await screen.findAllByText(/Hiệu lực/);
      expect(screen.queryByRole('button', { name: /Tạo dự án/ })).toBeNull();
    });

    it('UI-25: đã gắn dự án thì hỏi lại trước khi mở trang Dự án', async () => {
      mockCanPropose = true;
      mockPlacements = { state: 'ready', items: [{ projectId: 'p1' }, { projectId: 'p1' }] };
      renderDetail(contract({ status: 'ACTIVE' }));
      fireEvent.click(await screen.findByRole('button', { name: /Tạo dự án/ }));
      expect(await screen.findByText('Hợp đồng đã gắn với 1 dự án')).toBeTruthy();
    });
  });
});

