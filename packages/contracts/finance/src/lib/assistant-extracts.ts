import { defineAssistantExtracts } from '@enterprise-platform/contracts-assistant';

/**
 * Đọc chứng từ của phiếu chi cho Trợ lý: Trợ lý chỉ chép chữ và số như in; đổi ra số, ngày, tính độ tin cậy và quyết định
 * điền ô nào do mã của Tài chính làm (`evidence.ts`, form phiếu chi).
 */
export const FINANCE_ASSISTANT_EXTRACTS = defineAssistantExtracts('finance', {
  invoice: {
    key: 'finance.invoice.extract',
    title: 'Đọc hoá đơn, chứng từ chi',
    // Tệp đã lưu: route vé tải tự kiểm quyền xem phiếu. Tệp chưa lưu ở form: tệp của chính người dùng.
    permission: 'module.access',
    download: '/api/finance/v1/vouchers/{id}/attachments/{fileId}/download',
    maxDocuments: 3,
    kinds: {
      'vat-invoice': 'Hoá đơn giá trị gia tăng (GTGT)',
      'sales-invoice': 'Hoá đơn bán hàng',
      receipt: 'Biên lai, phiếu thu của bên nhận tiền, giấy báo nợ, ảnh xác nhận chuyển khoản',
      other: 'Giấy tờ khác: hợp đồng, báo giá, đề nghị thanh toán, bảng kê',
    },
    requiredFor: ['vat-invoice', 'sales-invoice'],
    fields: {
      invoiceSeries: { describe: 'Ký hiệu hoá đơn, ví dụ 1C26TAA', type: 'code' },
      invoiceNo: { describe: 'Số hoá đơn (ô "Số"), giữ các số 0 ở đầu', type: 'code', required: true },
      invoiceDate: { describe: 'Ngày lập hoá đơn; chứng từ khác thì ngày ghi trên chứng từ', type: 'date', required: true },
      sellerName: { describe: 'Tên đơn vị bán hàng hoặc bên nhận tiền', type: 'text', required: true },
      sellerTaxCode: { describe: 'Mã số thuế của bên bán, không phải của bên mua', type: 'taxcode' },
      itemsSummary: { describe: 'Tên hàng hoá, dịch vụ chính, chép một dòng ngắn', type: 'text' },
      amountBeforeTax: { describe: 'Cộng tiền hàng, chưa có thuế', type: 'money' },
      vatRate: { describe: 'Thuế suất GTGT khi cả hoá đơn chỉ một mức', type: 'percent' },
      vatAmount: { describe: 'Tiền thuế GTGT', type: 'money' },
      totalPayment: {
        describe: 'Tổng cộng tiền thanh toán đã gồm thuế; biên lai, chuyển khoản thì số tiền đã trả',
        type: 'money',
        required: true,
      },
    },
  },
});
