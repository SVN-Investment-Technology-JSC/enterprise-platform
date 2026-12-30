import { expectedSheetAmount, quoteExcelProblem } from '@enterprise-platform/contracts-crm';
import { fixtureDetail, fixtureLine, fixtureVersion } from '../quote-layout/quote-layout.fixtures';
import { mappedWorkbook, sampleWorkbook } from './quote-excel-export';
import { basicExcelTemplate, copyStandardTemplate, exportTemplates, quoteExcelLibrary, sameExcelLayout } from './quote-excel-library';
import { compareSheet, readQuoteExcel } from './quote-sheet.model';

const asFile = (bytes: Awaited<ReturnType<typeof mappedWorkbook>>) => ({
  name: 'thu.xlsx', size: bytes.byteLength, arrayBuffer: async () => bytes,
}) as File;

const detail = fixtureDetail(fixtureVersion({
  lines: [fixtureLine({ id: 'a', materialCode: '0009', unitPrice: 100, quantity: 3, lineAmount: 300 })],
  priceParts: { a: { origin: 'Việt Nam', material: 70, labor: 30 } },
}));

describe('Thư viện mẫu báo giá Excel', () => {
  it('chỉ dùng mẫu cơ bản khi chưa cấu hình, giữ thứ tự lưu và mẫu mặc định của công ty', () => {
    const inactive = { ...basicExcelTemplate, id: 'off', active: false };
    const custom = { ...basicExcelTemplate, id: 'company', name: 'Mẫu công ty', isDefault: true };
    const second = { ...basicExcelTemplate, id: 'other' };
    const current = [second, inactive, custom];
    expect(exportTemplates([])).toEqual([basicExcelTemplate]);
    expect(exportTemplates(current)).toEqual([custom, second]);
    expect(exportTemplates([custom, inactive])).toEqual([custom]);
    expect(current[0]).toBe(second);
  });

  it('sao chép độc lập, tránh trùng tên và không đổi mặc định khi có mẫu riêng', () => {
    const first = copyStandardTemplate(quoteExcelLibrary[0], []);
    const next = copyStandardTemplate(quoteExcelLibrary[0], [first]);
    expect(first.isDefault).toBe(true);
    expect(next.isDefault).toBe(false);
    expect(next.id).not.toBe(first.id);
    expect(next.name).not.toBe(first.name);
    expect(sameExcelLayout(first, next)).toBe(true);
    next.headers[0][1] = 'Mã khác';
    next.columns.name = 5;
    next.widths[0] = 50;
    expect(sameExcelLayout(first, next)).toBe(false);
    expect(first.headers).toEqual(basicExcelTemplate.headers);
    expect(first.headers[0][1]).toBe('Mã hàng');
    expect(first.columns.name).toBe(2);
    expect(first.widths[0]).toBe(7);
  });

  it.each(quoteExcelLibrary)('kiểm tra mẫu $kind từ tệp minh họa tới bản gửi khách', async (standard) => {
    const { template, example } = standard;
    expect(quoteExcelProblem(template)).toBeUndefined();
    const file = asFile(await sampleWorkbook(standard));
    const [sample] = await readQuoteExcel(file);
    expect(sample.error).toBeUndefined();
    expect(sample.code).toBeUndefined();
    expect(sample.version).toBeUndefined();
    expect(sample.rows).toHaveLength(1);
    expect(sample.rows[0]).toMatchObject({ ...example, amount: expectedSheetAmount(example) });
    expect(sample.templateName).toBe(template.name);
    const local = { ...copyStandardTemplate(standard, []), name: 'Tên riêng của tenant' };
    const [localSample] = await readQuoteExcel(file, [local]);
    expect(localSample.templateName).toBe(local.name);
    const [sent] = await readQuoteExcel(asFile(await mappedWorkbook(detail, local)), [local]);
    expect(sent.templateName).toBe(local.name);
    expect(sent.rows[0]).toMatchObject({ code: '0009', amount: 300, key: 'a' });
    expect(compareSheet(detail, sent)).toEqual([]);
    sent.rows[0].quantity = 4;
    sent.rows[0].amount = 400;
    expect(compareSheet(detail, sent)).toMatchObject([
      { lineId: 'a', quantity: true, price: false, incoming: { material: 70, labor: 30, origin: 'Việt Nam' } },
    ]);
  });

  it('bản chuẩn cũ vẫn đọc được sau khi công ty dùng mẫu riêng cùng tiêu đề', async () => {
    const local = { ...copyStandardTemplate(quoteExcelLibrary[0], []), name: 'Mẫu riêng' };
    const [sheet] = await readQuoteExcel(asFile(await mappedWorkbook(detail, basicExcelTemplate)), [local]);
    expect(sheet.templateName).toBe(basicExcelTemplate.name);
    expect(compareSheet(detail, sheet)).toEqual([]);
  });
});
