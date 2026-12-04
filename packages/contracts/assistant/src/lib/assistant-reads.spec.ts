import { toAssistantItem } from './assistant-common.js';
import { assistantReadProblems, defineAssistantReads, type AssistantReadDefinition } from './assistant-reads.js';

const VALID: AssistantReadDefinition = {
  key: 'finance.vouchers',
  title: 'Phiếu thu chi',
  describe: 'Phiếu thu, phiếu chi theo ngày.',
  permission: 'finance.read',
  path: '/api/finance/v1/vouchers?limit=200',
  rows: 'items',
  page: '/modules/finance#vouchers',
  columns: { code: 'Số phiếu', amount: { label: 'Số tiền', type: 'number' } },
  params: { from: { describe: 'Từ ngày', type: 'date' } },
};
const problemsOf = (change: Partial<AssistantReadDefinition>) =>
  assistantReadProblems(defineAssistantReads('finance', { vouchers: { ...VALID, ...change } }));

describe('assistantReadProblems', () => {
  it('khai báo hợp lệ; Trợ lý không nhận khoá quyền', () => {
    expect(problemsOf({})).toEqual([]);
    expect(toAssistantItem({ ...VALID, module: 'finance' })).not.toHaveProperty('permission');
  });

  it('chặn ô nhạy cảm kể cả khi nằm trong đối tượng con', () => {
    expect(problemsOf({ columns: { 'employee.salaryGrade': 'Ngạch' } })).toEqual([
      'finance/vouchers: ô "employee.salaryGrade" không được đưa cho mô hình.',
    ]);
  });

  it('dòng thẻ báo: chỉ dùng tham số đã khai, không đọc ô nhạy cảm, mở trang trong ERP', () => {
    const report = { label: 'Phiếu tới hạn', unit: 'phiếu', params: { from: 'today' }, id: 'id', name: 'code', link: '/modules/finance#vouchers/{id}' };
    const params = { from: { describe: 'Từ ngày', type: 'date' }, scope: { describe: 'Phạm vi', type: 'choice', values: { mine: 'Của tôi' } } } as const;
    expect(problemsOf({ params, report: { ...report, params: { from: 'today', scope: 'mine' } } })).toEqual([]);
    expect(problemsOf({ params, report: { ...report, params: { to: 'today', scope: 'all' }, name: 'bankName', link: 'https://ngoai.test' } })).toEqual([
      'finance/vouchers: report: "to=today" không có trong params.',
      'finance/vouchers: report: "scope=all" không có trong params.',
      'finance/vouchers: report: ô "bankName" không được đưa cho mô hình.',
      'finance/vouchers: report: link phải là trang /modules/....',
    ]);
  });

  it('báo đường dẫn, trang, quyền và tham số sai', () => {
    expect(
      problemsOf({
        path: '/api/internal/vouchers',
        page: '/finance',
        permission: 'hrm.read',
        columns: { code: 'Số', number: 'Số' },
        params: { kind: { describe: 'Loại', type: 'choice' } },
      }),
    ).toEqual([
      'finance/vouchers: quyền "hrm.read" không thuộc phân hệ "finance".',
      'finance/vouchers: path phải là /api/... và không dùng route nội bộ.',
      'finance/vouchers: page phải là trang /modules/....',
      'finance/vouchers: nhãn cột bị trùng.',
      'finance/vouchers: tham số "kind": chỉ loại choice có values, và phải có.',
    ]);
  });
});
