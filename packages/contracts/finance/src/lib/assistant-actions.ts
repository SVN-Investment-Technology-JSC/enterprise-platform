import { defineAssistantActions, draftOf } from '@enterprise-platform/contracts-assistant';
import type { SaveFinanceVoucherRequest } from './contracts-finance.js';

/** Các ô Trợ lý được điền. Số tài khoản và ngân hàng của người nộp, người nhận do người dùng tự nhập. */
const voucherDraft = (kind: 'RECEIPT' | 'PAYMENT', word: 'thu' | 'chi', person: string) =>
  draftOf<SaveFinanceVoucherRequest>({
    content: { describe: `Nội dung ${word}, một câu ngắn theo lời người dùng hoặc hoá đơn.`, required: true },
    voucherDate: `Ngày ${word} YYYY-MM-DD. Không nói thì bỏ trống: form lấy hôm nay.`,
    reasonId: {
      describe: `Lý do ${word}: id của mục có kind là ${kind} và tên khớp việc người dùng nói.`,
      lookup: '/api/finance/v1/catalogs',
      columns: ['kind'],
      required: true,
    },
    accountId: {
      describe: `Tài khoản ${word} của công ty: id của tài khoản; accountType CASH là quỹ tiền mặt, BANK là tài khoản ngân hàng.`,
      lookup: '/api/finance/v1/accounts',
      columns: ['accountType'],
      required: true,
    },
    counterpartyName: `${person}: tên người hoặc đơn vị.`,
    allocation: {
      describe: 'Dự án của khoản tiền khi người dùng nhắc tới dự án: id của dự án, dạng chuỗi.',
      lookup: '/api/finance/v1/workspace/projects',
    },
    lines: {
      describe:
        'Các khoản tiền: [{ "description": diễn giải, "quantity": số lượng, "unitAmount": đơn giá }], số tiền là số nguyên đồng. Có hoá đơn thì mỗi hoá đơn một khoản, quantity 1, unitAmount là tổng thanh toán đã gồm thuế.',
      required: true,
    },
    taxRate: 'Thuế suất (%) khi số tiền đã gồm thuế, ví dụ 8. Không có thuế thì bỏ trống.',
    invoices:
      'Hoá đơn kèm theo: [{ "invoiceNo": số hoá đơn, "invoiceDate": YYYY-MM-DD, "taxCode": mã số thuế bên bán, "amount": tổng thanh toán }].',
  });

/** Thao tác Trợ lý của Tài chính: mở chính form tạo phiếu, điền sẵn bản nháp; người dùng xem lại rồi gửi duyệt. */
export const FINANCE_ASSISTANT_ACTIONS = defineAssistantActions('finance', {
  createPayment: {
    key: 'finance.payment.create',
    title: 'Tạo phiếu chi',
    hints: ['soạn phiếu chi', 'lập phiếu chi', 'ghi khoản chi', 'gửi ảnh hoá đơn'],
    permission: 'finance.payment.create',
    page: '/modules/finance/payments',
    draft: voucherDraft('PAYMENT', 'chi', 'Người nhận tiền'),
  },
  createReceipt: {
    key: 'finance.receipt.create',
    title: 'Tạo phiếu thu',
    hints: ['soạn phiếu thu', 'lập phiếu thu', 'ghi khoản thu'],
    permission: 'finance.receipt.create',
    page: '/modules/finance/receipts',
    draft: voucherDraft('RECEIPT', 'thu', 'Người nộp tiền'),
  },
});
