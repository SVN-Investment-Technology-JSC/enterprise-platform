import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assistantExtractProblems, toAssistantItem, type AssistantExtractField } from '@enterprise-platform/contracts-assistant';
import { FINANCE_ASSISTANT_EXTRACTS } from './assistant-extracts.js';
import type { FinanceVoucherInvoice } from './contracts-finance.js';

const { invoice } = FINANCE_ASSISTANT_EXTRACTS;

describe('FINANCE_ASSISTANT_EXTRACTS', () => {
  it('khai báo hợp lệ theo chuẩn của Trợ lý; khoá không đổi sau khi phát hành', () => {
    expect(assistantExtractProblems(FINANCE_ASSISTANT_EXTRACTS)).toEqual([]);
    expect(invoice.key).toBe('finance.invoice.extract');
    expect(invoice.module).toBe('finance');
    expect(toAssistantItem(invoice)).not.toHaveProperty('permission');
  });

  it('download là route vé tải tệp đính kèm của finance.controller.ts', () => {
    const source = readFileSync(join(__dirname, '../../../../modules/finance/src/lib/presentation/finance.controller.ts'), 'utf8');
    const route = invoice.download?.replace('/api/finance/v1/', '').replace('{id}', ':id').replace('{fileId}', ':attachmentId');
    expect(source).toContain(`@Get('${route}')`);
  });

  it('ô bắt buộc là các ô đủ để điền một hoá đơn của phiếu', () => {
    const fields: Readonly<Record<string, AssistantExtractField>> = invoice.fields;
    const required = Object.entries(fields).flatMap(([name, field]) => (field.required ? [name] : []));
    expect(required).toEqual(['invoiceNo', 'invoiceDate', 'sellerName', 'totalPayment']);
    const filled: readonly (keyof FinanceVoucherInvoice)[] = ['invoiceNo', 'invoiceDate'];
    expect(filled.every((name) => name in invoice.fields)).toBe(true);
    expect(invoice.requiredFor).toEqual(['vat-invoice', 'sales-invoice']);
  });
});
