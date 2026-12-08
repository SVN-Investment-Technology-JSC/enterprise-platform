import { toAssistantItem } from './assistant-common.js';
import {
  assistantExtractProblems,
  defineAssistantExtracts,
  type AssistantExtractDefinition,
} from './assistant-extracts.js';

const VALID: AssistantExtractDefinition = {
  key: 'finance.invoice.extract',
  title: 'Đọc hoá đơn',
  permission: 'module.access',
  download: '/api/finance/v1/vouchers/{id}/attachments/{fileId}/download',
  maxDocuments: 3,
  kinds: { 'vat-invoice': 'Hoá đơn GTGT', receipt: 'Biên lai' },
  requiredFor: ['vat-invoice'],
  fields: {
    invoiceNo: { describe: 'Số hoá đơn', type: 'code', required: true },
    sellerTaxCode: { describe: 'Mã số thuế bên bán', type: 'taxcode' },
    totalPayment: { describe: 'Tổng tiền thanh toán', type: 'money', required: true },
  },
};

/** Lỗi của một khai báo sai đúng phần `change`. */
const problemsOf = (change: Partial<AssistantExtractDefinition>, module = 'finance') =>
  assistantExtractProblems(defineAssistantExtracts(module, { invoice: { ...VALID, ...change } }));

describe('defineAssistantExtracts', () => {
  it('gắn phân hệ, khoá khai báo; Trợ lý không nhận khoá quyền', () => {
    const extracts = defineAssistantExtracts('finance', { invoice: VALID });
    expect(extracts.invoice.module).toBe('finance');
    expect(Object.isFrozen(extracts.invoice)).toBe(true);
    expect(toAssistantItem(extracts.invoice)).not.toHaveProperty('permission');
  });
});

describe('assistantExtractProblems', () => {
  it('khai báo hợp lệ; không có download cũng hợp lệ', () => {
    expect(problemsOf({})).toEqual([]);
    expect(problemsOf({ download: undefined })).toEqual([]);
  });

  it('ô đọc TỪ chứng từ nên tên ô mã số thuế được phép', () => {
    expect(problemsOf({ fields: { sellerTaxCode: { describe: 'Mã số thuế', type: 'taxcode' } }, requiredFor: [] })).toEqual([]);
  });

  it('báo khoá sai dạng hoặc sai tiền tố của phân hệ', () => {
    expect(problemsOf({ key: 'finance.invoice' })).toEqual([
      'finance/invoice: key "finance.invoice" phải có dạng <tiền tố>.<đối tượng>.extract, chữ thường.',
    ]);
    expect(problemsOf({ key: 'hrm.invoice.extract' })).toEqual([
      'finance/invoice: key "hrm.invoice.extract" phải bắt đầu bằng "finance.".',
    ]);
  });

  it('báo tên ô, mô tả, loại ô sai', () => {
    expect(
      problemsOf({
        fields: {
          InvoiceNo: { describe: 'Số', type: 'code' },
          invoice_date: { describe: 'Ngày', type: 'date' },
          sellerName: { describe: ' ', type: 'text' },
          vatRate: { describe: 'Thuế suất', type: 'number' as never },
        },
        requiredFor: [],
      }),
    ).toEqual([
      'finance/invoice: tên ô "InvoiceNo" phải là camelCase, bắt đầu bằng chữ thường.',
      'finance/invoice: tên ô "invoice_date" phải là camelCase, bắt đầu bằng chữ thường.',
      'finance/invoice: ô "sellerName" thiếu describe.',
      'finance/invoice: ô "vatRate" có type "number" không hợp lệ.',
    ]);
  });

  it('báo số ô ngoài 1–20', () => {
    expect(problemsOf({ fields: {}, requiredFor: [] })).toEqual(['finance/invoice: fields phải có từ 1 đến 20 ô.']);
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`field${i}`, { describe: 'Ô', type: 'text' as const }]));
    expect(problemsOf({ fields: many, requiredFor: [] })).toEqual(['finance/invoice: fields phải có từ 1 đến 20 ô.']);
  });

  it('báo kinds rỗng, mã loại sai, thiếu mô tả, requiredFor có mã lạ', () => {
    expect(problemsOf({ kinds: {}, requiredFor: [] })).toEqual(['finance/invoice: kinds phải có từ 1 đến 8 loại.']);
    expect(problemsOf({ kinds: { VAT: 'Hoá đơn', 'sales_invoice': 'Hoá đơn bán hàng', receipt: ' ' }, requiredFor: ['vat-invoice'] })).toEqual([
      'finance/invoice: mã loại "VAT" chỉ gồm chữ thường và dấu gạch nối.',
      'finance/invoice: mã loại "sales_invoice" chỉ gồm chữ thường và dấu gạch nối.',
      'finance/invoice: loại "receipt" thiếu mô tả.',
      'finance/invoice: requiredFor có mã "vat-invoice" không có trong kinds.',
    ]);
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`kind-${'abcdefghi'[i]}`, 'Loại']));
    expect(problemsOf({ kinds: nine, requiredFor: [] })).toEqual(['finance/invoice: kinds phải có từ 1 đến 8 loại.']);
  });

  it('báo maxDocuments ngoài 1–5', () => {
    expect(problemsOf({ maxDocuments: 0 })).toEqual(['finance/invoice: maxDocuments phải từ 1 đến 5.']);
    expect(problemsOf({ maxDocuments: 6 })).toEqual(['finance/invoice: maxDocuments phải từ 1 đến 5.']);
    expect(problemsOf({ maxDocuments: 1.5 })).toEqual(['finance/invoice: maxDocuments phải từ 1 đến 5.']);
  });

  it('báo download thiếu {fileId}, lặp {id}, dùng route nội bộ, thuộc phân hệ khác', () => {
    const shape = 'finance/invoice: download phải chứa đúng một {id} và một {fileId}.';
    expect(problemsOf({ download: '/api/finance/v1/vouchers/{id}/attachments/download' })).toEqual([shape]);
    expect(problemsOf({ download: '/api/finance/v1/vouchers/{id}/{id}/{fileId}/download' })).toEqual([shape]);
    expect(problemsOf({ download: '/api/finance/v1/vouchers/{id}/attachments/{fileId}/{name}' })).toEqual([shape]);
    expect(problemsOf({ download: '/api/finance/v1/internal/vouchers/{id}/attachments/{fileId}' })).toEqual([
      'finance/invoice: download phải là /api/... và không dùng route nội bộ.',
    ]);
    expect(problemsOf({ download: '/api/hrm/v1/files/{id}/{fileId}' })).toEqual([
      'finance/invoice: download phải là route của chính phân hệ: /api/finance/v1/....',
    ]);
  });

  it('download chỉ gồm chữ, số, /, _, -, {, } như Trợ lý kiểm; không có ".."', () => {
    const chars = 'finance/invoice: download chỉ được gồm chữ, số, /, _, -, {, } và không có "..".';
    expect(problemsOf({ download: '/api/finance/v1/vouchers/{id}/attachments/{fileId}/download?x=1' })).toEqual([chars]);
    expect(problemsOf({ download: '/api/finance/v1/vouchers/{id}/../attachments/{fileId}' })).toEqual([chars]);
    expect(problemsOf({ download: '/api/finance/v1/vouchers/{id}/tệp/{fileId}' })).toEqual([chars]);
    expect(problemsOf({ download: '/api/finance/v1/vouchers/{id}/attachments/{fileId}.pdf' })).toEqual([chars]);
  });

  it('phân hệ có route khác tên phân hệ (Quy trình ở /api/procedure)', () => {
    const procedure = {
      key: 'procedure.document.extract',
      permission: 'procedure.access',
      download: '/api/procedure/v1/instances/{id}/attachments/{fileId}/download',
    } as const;
    expect(problemsOf(procedure, 'procedure-engine')).toEqual([]);
    expect(problemsOf({ ...procedure, download: '/api/procedure-engine/v1/instances/{id}/attachments/{fileId}' }, 'procedure-engine')).toEqual([
      'procedure-engine/invoice: download phải là route của chính phân hệ: /api/procedure/v1/....',
    ]);
  });
});
