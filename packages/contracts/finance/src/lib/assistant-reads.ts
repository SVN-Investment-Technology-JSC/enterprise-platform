import { defineAssistantReads } from '@enterprise-platform/contracts-assistant';
import {
  FINANCE_ACCOUNT_TYPE_LABELS,
  FINANCE_VOUCHER_STATUS_LABELS,
  type FinanceVoucherKind,
} from './contracts-finance.js';

const REPORT = { permission: 'finance.read', path: '/api/finance/v1/reports/summary', page: '/modules/finance/reports' } as const;

/** Danh sách phiếu, không có phiếu lương: API bắt buộc chọn một loại nên mỗi loại là một nguồn. */
const vouchers = (kind: FinanceVoucherKind) =>
  ({
    permission: 'finance.read',
    path: `/api/finance/v1/vouchers?kind=${kind}&excludePayroll=true&pageSize=500`,
    rows: 'items',
    total: 'total',
  }) as const;

const VOUCHER_PARAMS = {
  from: { describe: 'Từ ngày phiếu', type: 'date' },
  to: { describe: 'Đến ngày phiếu', type: 'date' },
  search: { describe: 'Mã phiếu, nội dung, lý do, người nộp hoặc nhận tiền, người lập, mã hoặc tên dự án', type: 'text' },
  status: { describe: 'Đã ghi sổ hay chưa', type: 'choice', values: { DRAFT: 'Chưa ghi sổ (nháp, chờ duyệt, chờ ghi sổ)', APPROVED: 'Đã ghi sổ' } },
  scope: {
    describe: 'Chỉ phiếu liên quan tới người hỏi',
    type: 'choice',
    values: { mine: 'Tôi lập', 'to-approve': 'Chờ tôi duyệt', 'to-post': 'Chờ tôi ghi sổ' },
  },
} as const;

const voucherColumns = (reason: string, person: string) =>
  ({
    code: 'Mã phiếu',
    voucherDate: { label: 'Ngày', type: 'date' },
    content: 'Nội dung',
    reasonName: reason,
    counterpartyName: person,
    'allocation.projectName': 'Dự án',
    totalAmount: { label: 'Số tiền', type: 'number' },
    status: { label: 'Trạng thái', values: FINANCE_VOUCHER_STATUS_LABELS },
    createdByName: 'Người lập',
    sourceCode: 'Hồ sơ quy trình',
  }) as const;

/**
 * Nguồn số liệu Trợ lý đọc được ở Tài chính. Mọi nguồn cần `finance.read`: quyền này xem được toàn bộ phiếu, báo cáo và số
 * dư, nên người chỉ lập phiếu không nhận số của riêng mình như số của công ty.
 */
export const FINANCE_ASSISTANT_READS = defineAssistantReads('finance', {
  cashflow: {
    ...REPORT,
    key: 'finance.cashflow',
    title: 'Thu chi theo thời gian',
    describe: 'Tiền công ty đã thu, đã chi theo từng ngày; khoảng dài hơn 62 ngày thì theo từng tháng.',
    rows: 'cashflow',
    params: {
      from: { describe: 'Từ ngày', type: 'date', required: true },
      to: { describe: 'Đến ngày', type: 'date', required: true },
    },
    columns: {
      period: 'Kỳ',
      receipts: { label: 'Thu', type: 'number' },
      payments: { label: 'Chi', type: 'number' },
      net: { label: 'Thu trừ chi', type: 'number' },
    },
  },
  projectPayments: {
    ...REPORT,
    key: 'finance.project-payment',
    title: 'Chi theo dự án',
    describe: 'Tổng tiền đã chi cho từng dự án trong một khoảng ngày; mỗi dòng là một dự án.',
    rows: 'paymentsByProject',
    params: {
      from: { describe: 'Từ ngày; hỏi từ trước tới nay thì lùi 10 năm', type: 'date', required: true },
      to: { describe: 'Đến ngày', type: 'date', required: true },
    },
    columns: {
      name: 'Dự án',
      amount: { label: 'Đã chi', type: 'number' },
      count: { label: 'Số phiếu', type: 'number' },
    },
  },
  payments: {
    ...vouchers('PAYMENT'),
    key: 'finance.payment',
    title: 'Phiếu chi',
    describe:
      'Từng phiếu chi, cả phiếu chưa ghi sổ: chi việc gì, cho ai, cho dự án nào, phiếu nào chờ duyệt hay chờ ghi sổ. Không có phiếu lương; hỏi tổng chi thì đọc finance.cashflow.',
    page: '/modules/finance/payments',
    params: VOUCHER_PARAMS,
    columns: voucherColumns('Lý do chi', 'Người nhận tiền'),
  },
  receipts: {
    ...vouchers('RECEIPT'),
    key: 'finance.receipt',
    title: 'Phiếu thu',
    describe: 'Từng phiếu thu, cả phiếu chưa ghi sổ: thu khoản gì, của ai, của dự án nào, phiếu nào chờ duyệt hay chờ ghi sổ.',
    page: '/modules/finance/receipts',
    params: VOUCHER_PARAMS,
    columns: voucherColumns('Lý do thu', 'Người nộp tiền'),
  },
  accounts: {
    key: 'finance.account',
    title: 'Số dư tài khoản',
    describe: 'Tiền hiện có ở từng quỹ tiền mặt và tài khoản ngân hàng của công ty.',
    permission: 'finance.read',
    path: '/api/finance/v1/accounts',
    page: '/modules/finance/accounts',
    columns: {
      name: 'Tài khoản',
      accountType: { label: 'Loại', values: FINANCE_ACCOUNT_TYPE_LABELS },
      balance: { label: 'Số dư', type: 'number' },
      pendingOut: { label: 'Đang chờ chi', type: 'number' },
    },
  },
});
