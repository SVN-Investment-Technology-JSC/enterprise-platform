import {
  CRM_TASKS_PATH,
  filterTasks,
  isQuoteTask,
  recordTarget,
  taskFilterOptions,
  taskHeading,
  taskSubLine,
  taskTitle,
  approvalModeText,
  awaitingNoticeText,
  crmReturnPath,
  hasMargin,
  parseQuoteSub,
  procedureHrefOf,
  quoteSub,
  taskActionLabel,
  taskQuoteLabel,
  taskRowId,
  taskSortValue,
  taskTarget,
} from './tasks.model';
import { fixtureTask } from './tasks.fixtures';

const DIRECT = { subject: 'QUOTE', mode: 'DIRECT', procedureInstanceId: null, procedureInstanceCode: null } as const;

describe('đường dẫn báo giá trong hash (P3C7-06)', () => {
  it('quoteSub và parseQuoteSub đi một vòng; id trần vẫn đọc như trước', () => {
    expect(quoteSub('q1')).toBe('q1');
    expect(quoteSub('q1', { panel: 'business-plan', fromTasks: true })).toBe('q1?panel=business-plan&from=tasks');
    expect(parseQuoteSub('q1')).toEqual({ quoteId: 'q1', fromTasks: false });
    expect(parseQuoteSub('q1?panel=business-plan&from=tasks')).toEqual({ quoteId: 'q1', panel: 'business-plan', fromTasks: true });
    expect(parseQuoteSub('q1?panel=khac&from=x')).toEqual({ quoteId: 'q1', panel: undefined, fromTasks: false });
  });

  it('returnTo là đường dẫn CRM hiện tại kèm hash; hash rỗng thì dùng mặc định', () => {
    expect(crmReturnPath('#quotes/q1?from=tasks', '#quotes/q1')).toBe('/modules/crm#quotes/q1?from=tasks');
    expect(crmReturnPath('', '#quotes/q1')).toBe('/modules/crm#quotes/q1');
    expect(crmReturnPath('#', 'tasks')).toBe('/modules/crm#tasks');
  });
});

describe('mở việc (TC-TSK-14, TC-TSK-15)', () => {
  it('qua Quy trình có hồ sơ: sang Quy trình kèm returnTo mã hoá về trang Việc cần xử lý', () => {
    const target = taskTarget(fixtureTask());
    expect(target).toEqual({
      kind: 'procedure',
      href: `/modules/procedure?returnTo=${encodeURIComponent(CRM_TASKS_PATH)}#workspace/inst-1`,
    });
    expect(taskActionLabel(fixtureTask())).toBe('Duyệt trên Quy trình');
  });

  it('trực tiếp: mở báo giá có nút quay về; PAKD thì mở sẵn khối PAKD', () => {
    expect(taskTarget(fixtureTask({ approval: DIRECT }))).toEqual({ kind: 'quote', sub: 'q1?from=tasks' });
    expect(taskTarget(fixtureTask({ kind: 'BUSINESS_PLAN_APPROVAL', approval: { ...DIRECT, subject: 'BUSINESS_PLAN' } }))).toEqual({
      kind: 'quote',
      sub: 'q1?panel=business-plan&from=tasks',
    });
    expect(taskActionLabel(fixtureTask({ approval: DIRECT }))).toBe('Mở để duyệt');
  });

  it('việc của tôi (không có đích duyệt): mở báo giá; PAKD bị từ chối mở sẵn khối PAKD', () => {
    expect(taskTarget(fixtureTask({ kind: 'QUOTE_REJECTED', approval: null }))).toEqual({ kind: 'quote', sub: 'q1?from=tasks' });
    expect(taskTarget(fixtureTask({ kind: 'BUSINESS_PLAN_REJECTED', approval: null }))).toEqual({ kind: 'quote', sub: 'q1?panel=business-plan&from=tasks' });
    expect(taskActionLabel(fixtureTask({ kind: 'QUOTE_READY_TO_SEND', approval: null }))).toBe('Mở báo giá');
    expect(taskActionLabel(fixtureTask({ kind: 'BUSINESS_PLAN_REJECTED', approval: null }))).toBe('Mở phương án');
  });

  it('qua Quy trình mà hồ sơ chưa tạo: mở báo giá trong CRM', () => {
    const pending = fixtureTask({ approval: { subject: 'QUOTE', mode: 'PROCEDURE', procedureInstanceId: null, procedureInstanceCode: null } });
    expect(taskTarget(pending)).toEqual({ kind: 'quote', sub: 'q1?from=tasks' });
    expect(procedureHrefOf(pending.approval, CRM_TASKS_PATH)).toBeUndefined();
  });

  it('khối ở danh sách báo giá: quay về danh sách, không gắn from=tasks', () => {
    expect(taskTarget(fixtureTask(), { returnTo: '/modules/crm#quotes', fromTasks: false })).toEqual({
      kind: 'procedure',
      href: `/modules/procedure?returnTo=${encodeURIComponent('/modules/crm#quotes')}#workspace/inst-1`,
    });
    expect(taskTarget(fixtureTask({ approval: DIRECT }), { fromTasks: false })).toEqual({ kind: 'quote', sub: 'q1' });
  });
});

describe('chữ hiển thị (TC-TSK-13)', () => {
  it('Cách duyệt: Qua Quy trình kèm mã hồ sơ, hoặc Trực tiếp', () => {
    expect(approvalModeText(fixtureTask().approval)).toBe('Qua Quy trình HS-0007');
    expect(approvalModeText(DIRECT)).toBe('Trực tiếp');
    expect(approvalModeText({ ...DIRECT, mode: 'PROCEDURE' })).toBe('Qua Quy trình (đang tạo hồ sơ)');
    expect(approvalModeText(null)).toBe('');
  });

  it('cột Biên ẩn khi mọi dòng không có biên', () => {
    expect(hasMargin([fixtureTask({ marginPercent: null }), fixtureTask()])).toBe(true);
    expect(hasMargin([fixtureTask({ marginPercent: null })])).toBe(false);
    expect(hasMargin([])).toBe(false);
  });

  it('nhãn báo giá và câu thông báo', () => {
    expect(taskQuoteLabel(fixtureTask())).toBe('BG2600001 - Báo giá bơm (v2)');
    expect(taskQuoteLabel(fixtureTask({ quoteName: null }))).toBe('BG2600001 (v2)');
    expect(awaitingNoticeText(DIRECT)).toBe('Báo giá này đang chờ bạn duyệt.');
    expect(awaitingNoticeText({ ...DIRECT, subject: 'BUSINESS_PLAN' })).toBe('Phương án kinh doanh của báo giá này đang chờ bạn duyệt.');
  });
});

describe('sắp xếp bảng việc', () => {
  const nameOf = (id: string | null) => (id === 'u9' ? 'Lê Văn C' : '');
  it('taskSortValue đọc đúng giá trị từng cột; tên người lấy từ server, thiếu thì từ danh bạ', () => {
    const task = fixtureTask({ ownerName: null, ownerUserId: 'u9', waitingOn: undefined, reasons: [] });
    expect(taskSortValue(task, 'quoteCode', nameOf)).toBe('BG2600001');
    expect(taskSortValue(task, 'kind', nameOf)).toBe('Duyệt báo giá');
    expect(taskSortValue(task, 'totalAmount', nameOf)).toBe(125000000);
    expect(taskSortValue(task, 'approval', nameOf)).toBe('Qua Quy trình HS-0007');
    expect(taskSortValue(task, 'owner', nameOf)).toBe('Lê Văn C');
    expect(taskSortValue(task, 'actor', nameOf)).toBe('Nguyễn Văn An');
    expect(taskSortValue(task, 'waitingOn', nameOf)).toBeNull();
    expect(taskSortValue(task, 'reasons', nameOf)).toBeNull();
    expect(taskSortValue(task, 'khác', nameOf)).toBeUndefined();
  });

  it('taskRowId phân biệt loại việc và phiên bản', () => {
    expect(taskRowId(fixtureTask())).toBe('QUOTE_APPROVAL:q1:2');
    expect(taskRowId(fixtureTask({ kind: 'BUSINESS_PLAN_APPROVAL' }))).not.toBe(taskRowId(fixtureTask()));
  });
});

describe('việc ngoài báo giá (vượt hạn mức, điều chỉnh công nợ, phương án thầu)', () => {
  const credit = fixtureTask({
    kind: 'ORDER_CREDIT_APPROVAL',
    quoteId: '',
    quoteCode: '',
    quoteName: null,
    versionNo: 0,
    subjectType: 'ORDER_CREDIT',
    subjectId: 'o1',
    subjectCode: 'DB01',
    orderId: 'o1',
    approval: { ...DIRECT, subject: 'ORDER_CREDIT' },
  });
  const adjustment = fixtureTask({
    kind: 'ADJUSTMENT_PENDING',
    quoteId: '',
    subjectType: 'ADJUSTMENT',
    subjectId: 'a1',
    subjectCode: 'DC01',
    orderCode: 'DB02',
    adjustmentDirection: 'INCREASE',
    customerId: 'c7',
  });
  // Máy chủ cũ không có subjectType: suy từ kind.
  const tender = fixtureTask({ kind: 'TENDER_PLAN_APPROVAL', quoteId: '', subjectId: 'opp1', opportunityId: 'opp1', subjectTitle: 'Gói thầu A', subjectCode: 'GT-1' });

  it('nơi mở: đơn bán, sổ công nợ của khách, cơ hội; báo giá như cũ', () => {
    expect(recordTarget(credit)).toEqual({ kind: 'order', orderId: 'o1' });
    expect(recordTarget(adjustment)).toEqual({ kind: 'receivables', customerId: 'c7' });
    expect(recordTarget(tender)).toEqual({ kind: 'opportunity', opportunityId: 'opp1' });
    expect(recordTarget(fixtureTask())).toEqual({ kind: 'quote', sub: 'q1?from=tasks' });
    // Việc đi Quy trình: taskTarget sang Quy trình, nút Mở vẫn mở chứng từ.
    expect(taskTarget({ ...credit, approval: { subject: 'ORDER_CREDIT', mode: 'PROCEDURE', procedureInstanceId: 'i9', procedureInstanceCode: null } }).kind).toBe('procedure');
    expect(taskActionLabel(adjustment)).toBe('Mở');
  });

  it('hợp đồng, đơn bán duyệt theo luồng: duyệt ở Quy trình, nút Mở mở đúng chứng từ', () => {
    const approval = { subject: 'CONTRACT', mode: 'PROCEDURE', procedureInstanceId: 'i1', procedureInstanceCode: null } as const;
    const contract = fixtureTask({ kind: 'CONTRACT_APPROVAL', quoteId: '', subjectId: 'k1', subjectTitle: 'Hợp đồng cáp', subjectCode: 'HD01', approval });
    expect(taskTarget(contract).kind).toBe('procedure');
    expect(recordTarget(contract)).toEqual({ kind: 'contract', contractId: 'k1' });
    expect([taskHeading(contract), taskSubLine(contract)]).toEqual(['Hợp đồng cáp', 'Hợp đồng HD01']);
    const order = fixtureTask({ kind: 'ORDER_PENDING', quoteId: '', subjectId: 'o1', orderId: 'o1', subjectCode: 'DB01', approval });
    expect(taskTarget(order)).toEqual({ kind: 'order', orderId: 'o1' });
    expect(taskHeading(order)).toBe('Đơn bán DB01');
  });

  it('tên dễ đọc, dòng phụ có mã; tiêu đề khối duyệt', () => {
    expect(taskTitle(fixtureTask())).toBe('Báo giá bơm');
    expect(taskSubLine(fixtureTask())).toBe('Báo giá BG2600001 · v2');
    expect(taskTitle(credit)).toBe('Công ty A');
    expect(taskSubLine(credit)).toBe('Đơn bán DB01');
    expect(taskHeading(credit)).toBe('Đơn bán DB01 vượt hạn mức công nợ');
    expect(taskSubLine(adjustment)).toBe('Tăng công nợ · DC01 · đơn DB02');
    expect(taskTitle(tender)).toBe('Gói thầu A');
    expect(taskHeading(tender)).toBe('Phương án chào thầu Gói thầu A');
  });

  it('bộ lọc theo loại có số đếm; việc báo giá nhận ra cả khi thiếu subjectType', () => {
    const tasks = [fixtureTask(), credit, adjustment, tender];
    expect(taskFilterOptions(tasks).map((option) => [option.value, option.count])).toEqual([
      ['ALL', 4],
      ['QUOTE', 1],
      ['BUSINESS_PLAN', 0],
      ['ORDER_CREDIT', 1],
      ['ADJUSTMENT', 1],
      ['TENDER_PLAN', 1],
      ['CONTRACT', 0],
      ['ORDER', 0],
      ['RECEIPT', 0],
    ]);
    expect(filterTasks(tasks, 'TENDER_PLAN')).toEqual([tender]);
    expect(filterTasks(tasks, 'ALL')).toBe(tasks);
    expect(isQuoteTask(fixtureTask())).toBe(true);
    expect(isQuoteTask(credit)).toBe(false);
    expect(taskRowId(credit)).toBe('ORDER_CREDIT_APPROVAL:o1:0');
  });

  it('lần thu bị trả lại: mở thẳng lần thu trong sổ công nợ của khách, nút "Mở"', () => {
    const receipt = fixtureTask({
      kind: 'RECEIPT_RETURNED',
      quoteId: '',
      quoteCode: '',
      quoteName: null,
      versionNo: 0,
      subjectType: 'RECEIPT',
      subjectId: 'r1',
      subjectCode: 'TT-0001',
      customerId: 'c7',
      approval: null,
    });
    expect(recordTarget(receipt)).toEqual({ kind: 'receipt', customerId: 'c7', receiptId: 'r1' });
    expect(taskTarget(receipt)).toEqual({ kind: 'receipt', customerId: 'c7', receiptId: 'r1' });
    expect(taskActionLabel(receipt)).toBe('Mở');
    expect(taskSubLine(receipt)).toBe('Lần thu tiền TT-0001');
    expect(taskHeading(receipt)).toBe('Lần thu TT-0001');
    expect(taskTitle(receipt)).toBe('Công ty A');
    expect(taskRowId(receipt)).toBe('RECEIPT_RETURNED:r1:0');
  });
});
