/**
 * @jest-environment jsdom
 */
import type { CrmTask } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fixtureTask, fixtureTaskList } from './tasks.fixtures';
import { ReasonsCell, TasksPage, focusedTask } from './tasks-page';
import { AwaitingApprovalBlock } from './awaiting-approval-block';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

jest.mock('antd', () => ({ Table: jest.requireActual('./table.fixtures').FixtureTable }));

jest.mock('@enterprise-platform/shared-ui', () => ({
  formatDateTime: (value: string) => (value ? `lúc ${value}` : ''),
  SearchableSelect: () => null,
  toast: { success: jest.fn(), error: jest.fn() },
}));

const mockGetMyTasks = jest.fn();
const mockQuoteAction = jest.fn();
const mockGetQuote = jest.fn();
const mockBusinessPlanAction = jest.fn();
const mockDecideOrderCredit = jest.fn();
const mockAdjustmentAction = jest.fn();
const mockTenderPlanAction = jest.fn();
const mockDecisionOptions = jest.fn();
const mockDecideProcedure = jest.fn();
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message || fallback,
  getMyTasks: (...args: unknown[]) => mockGetMyTasks(...args),
  getProcedureDecisionOptions: (...args: unknown[]) => mockDecisionOptions(...args),
  decideProcedure: (...args: unknown[]) => mockDecideProcedure(...args),
  quoteAction: (...args: unknown[]) => mockQuoteAction(...args),
  getQuote: (...args: unknown[]) => mockGetQuote(...args),
  businessPlanAction: (...args: unknown[]) => mockBusinessPlanAction(...args),
  getBusinessPlan: jest.fn(),
  decideOrderCredit: (...args: unknown[]) => mockDecideOrderCredit(...args),
  adjustmentAction: (...args: unknown[]) => mockAdjustmentAction(...args),
  listAdjustments: jest.fn(),
  tenderPlanAction: (...args: unknown[]) => mockTenderPlanAction(...args),
  getTender: jest.fn(),
}));

jest.mock('../crm-context', () => ({
  useCrm: () => ({ people: [{ userId: 'u2', displayName: 'Trần Thị Bình' }], capabilities: { isTenantAdmin: false, canManage: false } }),
}));

const DIRECT = { subject: 'QUOTE', mode: 'DIRECT', procedureInstanceId: null, procedureInstanceCode: null } as const;

const directQuote = (patch: Partial<CrmTask> = {}) => fixtureTask({ approval: DIRECT, revision: 7, ...patch });
const credit = (patch: Partial<CrmTask> = {}) =>
  fixtureTask({
    kind: 'ORDER_CREDIT_APPROVAL',
    quoteId: '',
    quoteCode: '',
    quoteName: null,
    versionNo: 0,
    marginPercent: null,
    subjectType: 'ORDER_CREDIT',
    subjectId: 'o1',
    subjectCode: 'DB2600001',
    orderId: 'o1',
    amount: 50000000,
    totalAmount: 50000000,
    balance: 90000000,
    creditLimit: 100000000,
    reasons: ['Vượt hạn mức 40.000.000'],
    approval: { ...DIRECT, subject: 'ORDER_CREDIT' },
    ...patch,
  });
const adjustment = (patch: Partial<CrmTask> = {}) =>
  credit({
    kind: 'ADJUSTMENT_APPROVAL',
    subjectType: 'ADJUSTMENT',
    subjectId: 'adj1',
    subjectCode: 'DC2600001',
    orderId: null,
    customerId: 'c9',
    revision: 3,
    adjustmentDirection: 'DECREASE',
    reasons: ['Trả hàng lỗi'],
    approval: { ...DIRECT, subject: 'ADJUSTMENT' },
    ...patch,
  });
const tender = (patch: Partial<CrmTask> = {}) =>
  credit({
    kind: 'TENDER_PLAN_APPROVAL',
    subjectType: 'TENDER_PLAN',
    subjectId: 'opp1',
    subjectCode: null,
    subjectTitle: 'Gói thầu trạm bơm',
    orderId: null,
    opportunityId: 'opp1',
    revision: 4,
    reasons: [],
    approval: { ...DIRECT, subject: 'TENDER_PLAN' },
    ...patch,
  });

beforeEach(() => {
  jest.clearAllMocks();
});

const panel = (name: RegExp) => screen.getByRole('region', { name });
const tab = (name: RegExp) => screen.getByRole('tab', { name });
const headers = () => screen.getAllByRole('columnheader').map((cell) => cell.textContent);

describe('Trang Việc cần xử lý: ba tab, duyệt ngay tại chỗ', () => {
  it('ba tab có số đếm, mở sẵn Chờ tôi duyệt; mỗi việc một khối duyệt, báo số việc ra ngoài', async () => {
    const list = fixtureTaskList({
      awaitingMe: [directQuote(), credit()],
      mine: [fixtureTask({ kind: 'QUOTE_REJECTED', quoteId: 'q3', approval: null })],
      waiting: [],
    });
    mockGetMyTasks.mockResolvedValue(list);
    const loaded = jest.fn();
    render(<TasksPage onOpenQuote={jest.fn()} onLoaded={loaded} />);

    expect(await screen.findByRole('region', { name: /Chờ bạn duyệt: Báo giá Báo giá bơm \(v2\)/ })).toBeTruthy();
    expect(loaded).toHaveBeenCalledWith(list);
    expect(tab(/Chờ tôi duyệt/).getAttribute('aria-selected')).toBe('true');
    expect(tab(/Chờ tôi duyệt/).textContent).toContain('2');
    expect(tab(/Việc của tôi/).textContent).toContain('1');
    expect(tab(/Đang chờ người khác duyệt/).textContent).toContain('0');
    const order = panel(/Đơn bán DB2600001 vượt hạn mức công nợ/);
    expect(order.textContent).toContain('Vượt hạn mức 40.000.000');
    expect(order.textContent).toContain('Dư nợ');
    expect(order.textContent).toContain('Hạn mức');
    expect(order.textContent).toContain('Nguyễn Văn An · lúc 2026-11-09T03:05:00.000Z');
    // Chờ tôi duyệt không phải bảng: không có cột mã.
    expect(screen.queryByRole('columnheader')).toBeNull();
  });

  it('Chờ tôi duyệt trống: mở tab đầu tiên có việc; trống hết thì câu trống gọn', async () => {
    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ waiting: [fixtureTask({ kind: 'QUOTE_PENDING', waitingOn: 'Trưởng nhóm' })] }));
    const { unmount } = render(<TasksPage onOpenQuote={jest.fn()} />);
    await waitFor(() => expect(tab(/Đang chờ người khác duyệt/).getAttribute('aria-selected')).toBe('true'));
    unmount();

    mockGetMyTasks.mockResolvedValue(fixtureTaskList());
    render(<TasksPage onOpenQuote={jest.fn()} />);
    expect(await screen.findByText('Không có việc nào đang chờ bạn duyệt.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Làm mới' }));
    await waitFor(() => expect(mockGetMyTasks).toHaveBeenCalledTimes(3));
  });

  it('lọc theo loại việc trong tab đang mở, có số đếm; đổi tab thì về Tất cả', async () => {
    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ awaitingMe: [directQuote(), credit(), adjustment(), tender()] }));
    render(<TasksPage onOpenQuote={jest.fn()} />);
    await screen.findByRole('region', { name: /Đơn bán DB2600001/ });
    const chips = within(screen.getByRole('radiogroup', { name: 'Loại việc' }));
    expect(chips.getAllByRole('radio').map((chip) => chip.textContent)).toEqual([
      'Tất cả4',
      'Báo giá1',
      'Phương án kinh doanh0',
      'Vượt hạn mức1',
      'Điều chỉnh công nợ1',
      'Phương án thầu1',
      'Hợp đồng0',
      'Đơn bán0',
      'Lần thu tiền0',
    ]);
    fireEvent.click(chips.getByRole('radio', { name: /Điều chỉnh công nợ/ }));
    expect(within(screen.getByRole('list', { name: 'Việc chờ tôi duyệt' })).getAllByRole('region')).toHaveLength(1);
    expect(panel(/Giảm trừ công nợ DC2600001/)).toBeTruthy();
    fireEvent.click(chips.getByRole('radio', { name: /Phương án kinh doanh/ }));
    expect(screen.getByText('Không có việc nào thuộc loại này đang chờ bạn duyệt.')).toBeTruthy();
    fireEvent.click(tab(/Việc của tôi/));
    expect(within(screen.getByRole('radiogroup', { name: 'Loại việc' })).getByRole('radio', { name: /Tất cả/ }).getAttribute('aria-checked')).toBe('true');
  });

  it('duyệt báo giá trực tiếp: gửi revision của việc, việc biến mất, số đếm và thanh bên cập nhật', async () => {
    const quote = directQuote();
    mockGetMyTasks.mockResolvedValueOnce(fixtureTaskList({ awaitingMe: [quote, credit()] })).mockResolvedValue(fixtureTaskList({ awaitingMe: [credit()] }));
    mockQuoteAction.mockResolvedValue({});
    const loaded = jest.fn();
    render(<TasksPage onOpenQuote={jest.fn()} onLoaded={loaded} />);
    const region = await screen.findByRole('region', { name: /Báo giá Báo giá bơm/ });
    fireEvent.change(within(region).getByRole('textbox', { name: 'Ý kiến duyệt' }), { target: { value: 'Đồng ý' } });
    fireEvent.click(within(region).getByRole('button', { name: /Duyệt/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /Báo giá Báo giá bơm/ })).toBeNull());
    expect(mockQuoteAction).toHaveBeenCalledWith('q1', 2, 'approve', { revision: 7, reason: 'Đồng ý' });
    await waitFor(() => expect(loaded).toHaveBeenLastCalledWith(fixtureTaskList({ awaitingMe: [credit()] })));
    expect(tab(/Chờ tôi duyệt/).textContent).toContain('1');
  });

  it('thiếu revision: đọc báo giá để lấy rồi mới duyệt', async () => {
    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ awaitingMe: [directQuote({ revision: undefined })] }));
    mockGetQuote.mockResolvedValue({ version: { revision: 11 } });
    mockQuoteAction.mockResolvedValue({});
    render(<TasksPage onOpenQuote={jest.fn()} />);
    const region = await screen.findByRole('region', { name: /Báo giá Báo giá bơm/ });
    fireEvent.click(within(region).getByRole('button', { name: /Duyệt/ }));
    await waitFor(() => expect(mockQuoteAction).toHaveBeenCalledWith('q1', 2, 'approve', { revision: 11, reason: null }));
    expect(mockGetQuote).toHaveBeenCalledWith('q1', 2);
  });

  it('từ chối cần lý do; vượt hạn mức, điều chỉnh (huỷ), phương án thầu gọi đúng API', async () => {
    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ awaitingMe: [credit(), adjustment(), tender()] }));
    mockDecideOrderCredit.mockResolvedValue({});
    mockAdjustmentAction.mockResolvedValue({});
    mockTenderPlanAction.mockResolvedValue({});
    render(<TasksPage onOpenQuote={jest.fn()} />);

    const order = await screen.findByRole('region', { name: /Đơn bán DB2600001/ });
    fireEvent.click(within(order).getByRole('button', { name: /Từ chối/ }));
    expect(within(order).getByRole('alert').textContent).toContain('Ghi lý do từ chối');
    expect(mockDecideOrderCredit).not.toHaveBeenCalled();
    fireEvent.change(within(order).getByRole('textbox', { name: 'Ý kiến duyệt' }), { target: { value: 'Khách nợ lâu' } });
    fireEvent.click(within(order).getByRole('button', { name: /Từ chối/ }));
    await waitFor(() => expect(mockDecideOrderCredit).toHaveBeenCalledWith('o1', 'reject', { reason: 'Khách nợ lâu' }));

    const adjust = panel(/Giảm trừ công nợ DC2600001/);
    fireEvent.change(within(adjust).getByRole('textbox', { name: 'Ý kiến duyệt' }), { target: { value: 'Sai số tiền' } });
    fireEvent.click(within(adjust).getByRole('button', { name: /Huỷ điều chỉnh/ }));
    await waitFor(() => expect(mockAdjustmentAction).toHaveBeenCalledWith('adj1', 'cancel', { revision: 3, reason: 'Sai số tiền' }));

    const plan = panel(/Phương án chào thầu Gói thầu trạm bơm/);
    expect(within(plan).getByRole('button', { name: /Trả về sửa/ })).toBeTruthy();
    fireEvent.click(within(plan).getByRole('button', { name: /Duyệt/ }));
    await waitFor(() => expect(mockTenderPlanAction).toHaveBeenCalledWith('opp1', 'approve', { version: 4, reason: null }));
  });

  it('lỗi khi duyệt: báo lỗi trong khối, việc vẫn còn', async () => {
    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ awaitingMe: [credit()] }));
    mockDecideOrderCredit.mockRejectedValue({ message: 'Đơn không có yêu cầu duyệt vượt hạn mức đang chờ.' });
    render(<TasksPage onOpenQuote={jest.fn()} />);
    const order = await screen.findByRole('region', { name: /Đơn bán DB2600001/ });
    fireEvent.click(within(order).getByRole('button', { name: /Duyệt/ }));
    expect((await within(order).findByRole('alert')).textContent).toContain('Đơn không có yêu cầu duyệt vượt hạn mức đang chờ.');
    expect(panel(/Đơn bán DB2600001/)).toBeTruthy();
  });

  it('qua Quy trình: nút "Duyệt trên Quy trình" sang hồ sơ, quay về Việc cần xử lý; không có ô duyệt tại chỗ', async () => {
    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ awaitingMe: [fixtureTask()] }));
    render(<TasksPage onOpenQuote={jest.fn()} />);
    const region = await screen.findByRole('region', { name: /Báo giá Báo giá bơm/ });
    const link = within(region).getByRole('link', { name: /Duyệt trên Quy trình/ });
    expect(link.getAttribute('href')).toBe(`/modules/procedure?returnTo=${encodeURIComponent('/modules/crm#tasks')}#workspace/inst-1`);
    expect(within(region).queryByRole('textbox')).toBeNull();
  });

  it('qua Quy trình mà Quy trình cho phép: duyệt báo giá ngay tại đây, vẫn giữ liên kết', async () => {
    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ awaitingMe: [fixtureTask()] }));
    mockDecisionOptions.mockResolvedValueOnce({ canApprove: true, canReject: true, stepId: 'step-1', roleStage: 'A', blocker: null });
    mockDecideProcedure.mockResolvedValueOnce({ status: 'completed', currentStepId: null, currentRoleStage: null });
    render(<TasksPage onOpenQuote={jest.fn()} />);
    const region = await screen.findByRole('region', { name: /Báo giá Báo giá bơm/ });
    const approve = await within(region).findByRole('button', { name: /Duyệt báo giá/ });
    expect(within(region).getByRole('link', { name: /Duyệt trên Quy trình/ })).toBeTruthy();
    fireEvent.click(approve);
    await waitFor(() => expect(mockGetMyTasks).toHaveBeenCalledTimes(2));
    expect(mockDecideProcedure).toHaveBeenCalledWith('inst-1', expect.objectContaining({ action: 'approve', expectedStepId: 'step-1' }));
  });

  it('Quy trình báo hồ sơ đã đổi (409): tải lại danh sách, việc đã xong thì biến mất', async () => {
    mockGetMyTasks.mockResolvedValueOnce(fixtureTaskList({ awaitingMe: [fixtureTask()] })).mockResolvedValue(fixtureTaskList());
    mockDecisionOptions.mockResolvedValue({ canApprove: true, canReject: true, stepId: 'step-1', roleStage: 'A', blocker: null });
    mockDecideProcedure.mockRejectedValueOnce({ statusCode: 409, message: 'Hồ sơ đã chuyển bước.' });
    render(<TasksPage onOpenQuote={jest.fn()} />);
    const region = await screen.findByRole('region', { name: /Báo giá Báo giá bơm/ });
    fireEvent.click(await within(region).findByRole('button', { name: /Duyệt báo giá/ }));
    expect(await screen.findByText('Không có việc nào đang chờ bạn duyệt.')).toBeTruthy();
    expect(mockGetMyTasks).toHaveBeenCalledTimes(2);
  });

  it('nút Mở: báo giá kèm quay về, đơn bán, sổ công nợ của khách, cơ hội', async () => {
    mockGetMyTasks.mockResolvedValue(
      fixtureTaskList({ awaitingMe: [directQuote({ kind: 'BUSINESS_PLAN_APPROVAL', approval: { ...DIRECT, subject: 'BUSINESS_PLAN' } }), credit(), adjustment(), tender()] }),
    );
    const openers = { onOpenQuote: jest.fn(), onOpenOrder: jest.fn(), onOpenReceivables: jest.fn(), onOpenOpportunity: jest.fn() };
    render(<TasksPage {...openers} />);
    const open = async (name: RegExp) => fireEvent.click(within(await screen.findByRole('region', { name })).getByRole('button', { name: 'Mở' }));
    await open(/Phương án kinh doanh của báo giá/);
    expect(openers.onOpenQuote).toHaveBeenCalledWith('q1?panel=business-plan&from=tasks');
    await open(/Đơn bán DB2600001/);
    expect(openers.onOpenOrder).toHaveBeenCalledWith('o1');
    await open(/Giảm trừ công nợ/);
    expect(openers.onOpenReceivables).toHaveBeenCalledWith('c9');
    await open(/Phương án chào thầu/);
    expect(openers.onOpenOpportunity).toHaveBeenCalledWith('opp1');
  });

  it('Việc của tôi: bảng gọn, cột đầu là tên (mã và phiên bản ở dòng phụ), bấm dòng mở báo giá', async () => {
    const onOpenQuote = jest.fn();
    mockGetMyTasks.mockResolvedValue(
      fixtureTaskList({
        mine: [fixtureTask({ kind: 'QUOTE_REJECTED', quoteId: 'q3', quoteCode: 'BG2600003', approval: null, reasons: ['Giá quá thấp'], actorName: null, actorUserId: 'u2' })],
      }),
    );
    render(<TasksPage onOpenQuote={onOpenQuote} />);
    await waitFor(() => expect(tab(/Việc của tôi/).getAttribute('aria-selected')).toBe('true'));
    expect(headers()).toEqual(['Nội dung', 'Khách hàng', 'Việc', 'Giá trị', 'Người duyệt', 'Lúc có kết quả', 'Lý do', 'Thao tác']);
    const row = screen.getByTestId('table-row');
    expect(row.textContent).toContain('Báo giá bơm');
    expect(row.textContent).toContain('Báo giá BG2600003 · v2');
    expect(row.textContent).toContain('Báo giá bị từ chối duyệt');
    expect(row.textContent).toContain('Trần Thị Bình');
    expect(row.textContent).toContain('Giá quá thấp');
    fireEvent.click(row);
    expect(onOpenQuote).toHaveBeenCalledWith('q3?from=tasks');
  });

  it('Việc của tôi: lần thu bị trả lại cần sửa, kèm lý do và kế toán trả lại; Mở thẳng lần thu trong sổ công nợ', async () => {
    const onOpenReceipt = jest.fn();
    mockGetMyTasks.mockResolvedValue(
      fixtureTaskList({
        mine: [
          fixtureTask({
            kind: 'RECEIPT_RETURNED',
            quoteId: '',
            quoteCode: '',
            quoteName: null,
            versionNo: 0,
            marginPercent: null,
            subjectType: 'RECEIPT',
            subjectId: 'r1',
            subjectCode: 'TT-0001',
            customerId: 'c9',
            customerName: 'Công ty B',
            amount: 5000000,
            totalAmount: 5000000,
            actorUserId: 'kt1',
            actorName: 'Kế toán Lan',
            reasons: ['Sai số tài khoản'],
            approval: null,
          }),
        ],
      }),
    );
    render(<TasksPage onOpenQuote={jest.fn()} onOpenReceipt={onOpenReceipt} />);
    await waitFor(() => expect(tab(/Việc của tôi/).getAttribute('aria-selected')).toBe('true'));
    const row = screen.getByTestId('table-row');
    expect(row.textContent).toContain('Lần thu tiền TT-0001');
    expect(row.textContent).toContain('Lần thu bị trả lại cần sửa');
    expect(row.textContent).toContain('Kế toán Lan');
    expect(row.textContent).toContain('Sai số tài khoản');
    fireEvent.click(within(row).getByRole('button', { name: 'Mở' }));
    expect(onOpenReceipt).toHaveBeenCalledWith('c9', 'r1');
  });

  it('Đang chờ người khác duyệt: cột Đang chờ, mọi loại việc; 15 việc một trang', async () => {
    const waiting = [
      fixtureTask({ kind: 'QUOTE_PENDING', quoteId: 'q7', waitingOn: 'Trưởng nhóm duyệt · Trần Văn B' }),
      credit({ kind: 'ORDER_CREDIT_PENDING', waitingOn: 'Quản lý kinh doanh' }),
      ...Array.from({ length: 18 }, (_, index) => fixtureTask({ kind: 'QUOTE_PENDING', quoteId: `w${index}` })),
    ];
    const onOpenOrder = jest.fn();
    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ waiting }));
    render(<TasksPage onOpenQuote={jest.fn()} onOpenOrder={onOpenOrder} />);
    await waitFor(() => expect(tab(/Đang chờ người khác duyệt/).getAttribute('aria-selected')).toBe('true'));
    expect(headers()).toEqual(['Nội dung', 'Khách hàng', 'Việc', 'Giá trị', 'Đang chờ', 'Người trình', 'Lúc trình', 'Lý do cần duyệt', 'Thao tác']);
    const rows = screen.getAllByTestId('table-row');
    expect(rows).toHaveLength(15);
    expect(rows[0].textContent).toContain('Trưởng nhóm duyệt · Trần Văn B');
    expect(rows[1].textContent).toContain('Đơn vượt hạn mức đang chờ duyệt');
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Mở' }));
    expect(onOpenOrder).toHaveBeenCalledWith('o1');
  });

  it('liên kết #tasks/<id> (thông báo chờ duyệt điều chỉnh công nợ): hiện đủ tới việc đó, tô và cuộn tới', async () => {
    const scroll = jest.fn();
    Element.prototype.scrollIntoView = scroll;
    const many = Array.from({ length: 24 }, (_, index) =>
      adjustment({ subjectId: `adj-${index}`, subjectCode: `DC26${String(index).padStart(5, '0')}` }),
    );
    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ awaitingMe: many, mine: [fixtureTask({ kind: 'QUOTE_REJECTED', quoteId: 'q3', approval: null })] }));
    render(<TasksPage onOpenQuote={jest.fn()} focusId="adj-22" />);
    const focused = await waitFor(() => {
      const item = document.querySelector('li[aria-current="true"]');
      expect(item).toBeTruthy();
      return item as HTMLElement;
    });
    expect(within(focused).getByRole('region').getAttribute('aria-label')).toContain('DC2600022');
    expect(document.querySelectorAll('li[aria-current="true"]')).toHaveLength(1);
    expect(tab(/Chờ tôi duyệt/).getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(screen.queryByText(/Việc trong thông báo không còn chờ xử lý/)).toBeNull();
  });

  it('liên kết tới việc ở tab khác thì mở tab đó; việc không còn thì báo một dòng, danh sách vẫn dùng được', async () => {
    mockGetMyTasks.mockResolvedValue(
      fixtureTaskList({ awaitingMe: [directQuote()], waiting: [adjustment({ kind: 'ADJUSTMENT_PENDING', subjectId: 'adj-9', waitingOn: 'Quản lý bán hàng' })] }),
    );
    const { unmount } = render(<TasksPage onOpenQuote={jest.fn()} focusId="adj-9" />);
    await waitFor(() => expect(tab(/Đang chờ người khác duyệt/).getAttribute('aria-selected')).toBe('true'));
    unmount();

    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ awaitingMe: [directQuote()] }));
    render(<TasksPage onOpenQuote={jest.fn()} focusId="adj-da-duyet" />);
    expect((await screen.findByText(/Việc trong thông báo không còn chờ xử lý/)).getAttribute('role')).toBe('status');
    expect(tab(/Chờ tôi duyệt/).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('region', { name: /Báo giá bơm/ })).toBeTruthy();
  });

  it('focusedTask: khớp id đối tượng hoặc báo giá, ưu tiên Chờ tôi duyệt, giải mã đoạn hash', () => {
    const list = fixtureTaskList({
      awaitingMe: [adjustment({ subjectId: 'a/1' })],
      mine: [fixtureTask({ kind: 'QUOTE_REJECTED', quoteId: 'q3', approval: null })],
      waiting: [adjustment({ kind: 'ADJUSTMENT_PENDING', subjectId: 'a/1' })],
    });
    expect(focusedTask(list, 'a%2F1')).toEqual({ group: 'awaiting', rowId: 'ADJUSTMENT_APPROVAL:a/1:0' });
    expect(focusedTask(list, 'q3')?.group).toBe('mine');
    expect(focusedTask(list, '')).toBeUndefined();
    expect(focusedTask(list, 'khong-co')).toBeUndefined();
  });

  it('lỗi tải: báo lỗi, không vỡ trang', async () => {
    mockGetMyTasks.mockRejectedValue({ statusCode: 500 });
    render(<TasksPage onOpenQuote={jest.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Không tải được việc cần xử lý.');
  });
});

describe('Khối Cần tôi duyệt ở danh sách báo giá (TC-TSK-16)', () => {
  it('có việc: hiện số (chỉ báo giá, PAKD), mở rộng thì liệt kê, bấm mở đúng nơi và quay về danh sách báo giá', async () => {
    mockGetMyTasks.mockResolvedValue(
      fixtureTaskList({ awaitingMe: [fixtureTask(), fixtureTask({ quoteId: 'q2', quoteCode: 'BG2600002', approval: DIRECT }), credit()] }),
    );
    const openQuote = jest.fn();
    const openProcedure = jest.fn();
    render(<AwaitingApprovalBlock onOpenQuote={openQuote} onOpenProcedure={openProcedure} />);
    expect(await screen.findByText('Cần tôi duyệt (2)')).toBeTruthy();
    expect(screen.queryByText(/BG2600001/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mở rộng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Duyệt trên Quy trình' }));
    expect(openProcedure).toHaveBeenCalledWith(`/modules/procedure?returnTo=${encodeURIComponent('/modules/crm#quotes')}#workspace/inst-1`);
    fireEvent.click(screen.getByRole('button', { name: 'BG2600002 - Báo giá bơm (v2)' }));
    expect(openQuote).toHaveBeenCalledWith('q2');
  });

  it('không có việc của báo giá hoặc lỗi tải: ẩn khối', async () => {
    mockGetMyTasks.mockResolvedValue(fixtureTaskList({ mine: [fixtureTask({ approval: null, kind: 'QUOTE_REJECTED' })], awaitingMe: [credit()] }));
    const { container, unmount } = render(<AwaitingApprovalBlock onOpenQuote={jest.fn()} />);
    await waitFor(() => expect(mockGetMyTasks).toHaveBeenCalled());
    expect(container.textContent).toBe('');
    unmount();

    mockGetMyTasks.mockRejectedValue({ statusCode: 404 });
    const second = render(<AwaitingApprovalBlock onOpenQuote={jest.fn()} />);
    await waitFor(() => expect(mockGetMyTasks).toHaveBeenCalledTimes(2));
    expect(second.container.textContent).toBe('');
  });
});

describe('ReasonsCell', () => {
  it('hiện lý do đầu và số lý do còn lại, đủ danh sách ở tooltip', () => {
    const { container } = render(<ReasonsCell reasons={['Chiết khấu vượt hạn mức', 'Có ghi đè giá', 'Biên thấp']} />);
    expect(container.textContent).toBe('Chiết khấu vượt hạn mức và 2 lý do khác');
    expect(container.firstElementChild?.getAttribute('title')).toBe('Chiết khấu vượt hạn mức\nCó ghi đè giá\nBiên thấp');
    const single = render(<ReasonsCell reasons={['Giá quá thấp']} />);
    expect(single.container.textContent).toBe('Giá quá thấp');
  });
});
