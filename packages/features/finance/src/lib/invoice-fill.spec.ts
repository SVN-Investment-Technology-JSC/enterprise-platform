import type { FinanceExtractValue } from '@enterprise-platform/contracts-finance';
import {
  dropFileMarks,
  fillEmpty,
  invoiceDraft,
  liveOwned,
  type InvoiceDraftMarks,
  type InvoiceFillDocument,
  type InvoiceFillForm,
  type InvoiceFillMark,
  type InvoiceFillOwned,
} from './invoice-fill';
import { assistantPatch } from './screens/voucher-form-screen';

const v = (text: string, page = 1, source: FinanceExtractValue['source'] = 'text', found = true): FinanceExtractValue => ({
  text,
  page,
  quote: `… ${text} …`,
  source,
  found,
});

const doc = (
  fields: Record<string, FinanceExtractValue>,
  kind = 'vat-invoice',
  fileKey = 'f1',
  fileName = 'hoa-don.pdf',
): InvoiceFillDocument => ({ kind, fields, fileKey, fileName });

/** Hoá đơn GTGT đọc từ lớp chữ PDF: 1.000.000 + 8% = 1.080.000. */
const INVOICE = {
  invoiceSeries: v('1C26TAA'),
  invoiceNo: v('0000123'),
  invoiceDate: v('01/12/2026'),
  sellerName: v('Công ty TNHH Vận tải An Phát'),
  sellerTaxCode: v('0101 234 567'),
  itemsSummary: v('Cước vận chuyển tháng 11'),
  amountBeforeTax: v('1.000.000'),
  vatRate: v('8%'),
  vatAmount: v('80.000'),
  totalPayment: v('1.080.000', 2),
};

describe('invoiceDraft', () => {
  it('một hoá đơn: dựng bản nháp cùng dạng draft của voucherDraft, tiền và ngày do mã đổi', () => {
    const { draft, marks } = invoiceDraft([doc(INVOICE)]);
    expect(draft).toEqual({
      content: 'Cước vận chuyển tháng 11',
      counterpartyName: 'Công ty TNHH Vận tải An Phát',
      taxRate: 8,
      lines: [{ description: 'Cước vận chuyển tháng 11', quantity: 1, unitAmount: 1_080_000 }],
      invoices: [{ invoiceNo: '0000123', invoiceDate: '2026-12-01', taxCode: '0101234567', amount: 1_080_000 }],
    });
    expect(marks.lines).toEqual([{ fileKey: 'f1', fileName: 'hoa-don.pdf', page: 2, quote: '… 1.080.000 …', uncertain: false }]);
    expect(marks.invoices[0]).toMatchObject({ page: 1, quote: '… 0000123 …', uncertain: false });
    expect(marks.content).toMatchObject({ quote: '… Cước vận chuyển tháng 11 …' });
  });

  it('không bao giờ có ngày chi, lý do, tài khoản, dự án', () => {
    const { draft } = invoiceDraft([doc(INVOICE)]);
    for (const field of ['voucherDate', 'postingDate', 'reasonId', 'accountId', 'allocation']) expect(draft).not.toHaveProperty(field);
  });

  it('ô low bị bỏ: không thấy trên trang, không đổi được, hay tiền hàng + thuế khác tổng', () => {
    const notFound = invoiceDraft([doc({ ...INVOICE, totalPayment: v('1.080.000', 1, 'text', false), sellerName: v('A', 1, 'image', false) })]);
    expect(notFound.draft.lines).toBeUndefined();
    expect(notFound.draft.counterpartyName).toBeUndefined();
    expect(notFound.draft.invoices).toEqual([{ invoiceNo: '0000123', invoiceDate: '2026-12-01', taxCode: '0101234567', amount: 0 }]);
    // Không có số tiền dùng được: để trống và đánh dấu cần kiểm (màu hổ phách).
    expect(notFound.marks.invoices[0].uncertain).toBe(true);

    const mismatch = invoiceDraft([doc({ ...INVOICE, totalPayment: v('1.800.000') })]);
    expect(mismatch.draft.lines).toBeUndefined();

    const badDate = invoiceDraft([doc({ ...INVOICE, invoiceDate: v('31/02/2026') })]);
    expect((badDate.draft.invoices as { invoiceDate: string }[])[0].invoiceDate).toBe('');
  });

  it('đọc từ ảnh (medium) vẫn điền nhưng ô tiền đánh dấu cần kiểm', () => {
    const image = Object.fromEntries(Object.entries(INVOICE).map(([name, value]) => [name, { ...value, source: 'image' as const }]));
    const { draft, marks } = invoiceDraft([doc(image)]);
    expect(draft.lines).toEqual([{ description: 'Cước vận chuyển tháng 11', quantity: 1, unitAmount: 1_080_000 }]);
    expect(marks.lines[0].uncertain).toBe(true);
    expect(marks.invoices[0].uncertain).toBe(true);
    expect(marks.content?.uncertain).toBe(false);
  });

  it('giấy tờ khác bị bỏ; biên lai cho một dòng chi nhưng không thành hoá đơn', () => {
    const receipt = doc({ sellerName: v('Nguyễn Văn B'), totalPayment: v('540.000') }, 'receipt', 'f2', 'bien-lai.jpg');
    const other = doc({ itemsSummary: v('Hợp đồng thuê xe'), totalPayment: v('9.000.000') }, 'other');
    const { draft } = invoiceDraft([other, receipt]);
    expect(draft).toEqual({
      counterpartyName: 'Nguyễn Văn B',
      lines: [{ description: 'Nguyễn Văn B', quantity: 1, unitAmount: 540_000 }],
    });
  });

  it('diễn giải lấy tên hàng, thiếu thì tên bên bán, cắt còn 200 ký tự', () => {
    const long = 'x'.repeat(250);
    const { draft } = invoiceDraft([doc({ sellerName: v(long), totalPayment: v('10.000') }, 'receipt')]);
    expect((draft.lines as { description: string }[])[0].description).toHaveLength(200);
  });

  it('hai bên bán khác nhau thì không điền người nhận tiền; cùng mã số thuế hay cùng tên sau chuẩn hoá thì điền', () => {
    const other = { ...INVOICE, invoiceNo: v('456'), sellerName: v('Công ty CP Xăng dầu Bình Minh'), sellerTaxCode: v('0309999999') };
    expect(invoiceDraft([doc(INVOICE), doc(other, 'vat-invoice', 'f2')]).draft.counterpartyName).toBeUndefined();
    const sameTax = { ...INVOICE, invoiceNo: v('456'), sellerName: v('VẬN TẢI AN PHÁT') };
    expect(invoiceDraft([doc(INVOICE), doc(sameTax, 'vat-invoice', 'f2')]).draft.counterpartyName).toBe('Công ty TNHH Vận tải An Phát');
    const sameName = { ...INVOICE, invoiceNo: v('456'), sellerName: v('CTY TNHH VẬN TẢI AN PHÁT'), sellerTaxCode: v('MST lạ') };
    expect(invoiceDraft([doc(INVOICE), doc(sameName, 'vat-invoice', 'f2')]).draft.counterpartyName).toBe('Công ty TNHH Vận tải An Phát');
  });

  it('cùng một hoá đơn đọc ở hai tệp chỉ tính một lần', () => {
    const { draft, marks } = invoiceDraft([doc(INVOICE), doc({ ...INVOICE, invoiceNo: v('123') }, 'vat-invoice', 'f2', 'chup-lai.jpg')]);
    expect(draft.lines).toHaveLength(1);
    expect(draft.invoices).toHaveLength(1);
    expect(marks.lines).toHaveLength(1);
  });

  it('cùng số hoá đơn, một bản không đọc được mã số thuế: vẫn là một hoá đơn, không nhân đôi tổng tiền', () => {
    const photo = doc({ ...INVOICE, invoiceNo: v('123', 1, 'image'), sellerTaxCode: v('01O1 23', 1, 'image') }, 'vat-invoice', 'f2', 'anh.jpg');
    const { draft } = invoiceDraft([doc(INVOICE), photo]);
    expect(draft.lines).toHaveLength(1);
    expect(draft.invoices).toHaveLength(1);
    // Hai bên bán khác mã số thuế, trùng số hoá đơn: hai hoá đơn khác nhau.
    const other = doc({ ...INVOICE, sellerTaxCode: v('0309999999') }, 'vat-invoice', 'f3');
    expect(invoiceDraft([doc(INVOICE), other]).draft.invoices).toHaveLength(2);
  });

  it('dòng 0 đồng: không sinh dòng chi; hoá đơn để trống số tiền, đánh dấu cần kiểm', () => {
    const { draft, marks } = invoiceDraft([doc({ ...INVOICE, amountBeforeTax: v('0'), vatAmount: v('0'), totalPayment: v('0') })]);
    expect(draft.lines).toBeUndefined();
    expect(draft.invoices).toEqual([expect.objectContaining({ invoiceNo: '0000123', amount: 0 })]);
    expect(marks.invoices[0].uncertain).toBe(true);
  });

  it('biên lai, ảnh chuyển khoản khớp tiền một hoá đơn hay tổng các hoá đơn thì bỏ (không nhân đôi tiền)', () => {
    const transfer = doc({ sellerName: v('CONG TY TNHH VAN TAI AN PHAT'), totalPayment: v('1.080.000') }, 'receipt', 'f2', 'chuyen-khoan.png');
    const { draft } = invoiceDraft([transfer, doc(INVOICE)]);
    expect(draft.lines).toEqual([{ description: 'Cước vận chuyển tháng 11', quantity: 1, unitAmount: 1_080_000 }]);
    expect(draft.taxRate).toBe(8);
    expect(draft.counterpartyName).toBe('Công ty TNHH Vận tải An Phát');
    // Một lần chuyển khoản trả cho hai hoá đơn.
    const second = doc({ ...INVOICE, invoiceNo: v('456'), amountBeforeTax: v('500.000'), vatAmount: v('40.000'), totalPayment: v('540.000') }, 'vat-invoice', 'f3');
    const both = doc({ sellerName: v('An Phát'), totalPayment: v('1.620.000') }, 'receipt', 'f4');
    expect(invoiceDraft([doc(INVOICE), second, both]).draft.lines).toHaveLength(2);
  });

  it('biên lai không khớp hoá đơn nào: vẫn là một dòng chi và không điền thuế suất', () => {
    const unrelated = doc({ sellerName: v('Nguyễn Văn B'), totalPayment: v('500.000') }, 'receipt', 'f3');
    const { draft } = invoiceDraft([doc(INVOICE), unrelated]);
    expect(draft.lines).toEqual([
      { description: 'Cước vận chuyển tháng 11', quantity: 1, unitAmount: 1_080_000 },
      { description: 'Nguyễn Văn B', quantity: 1, unitAmount: 500_000 },
    ]);
    expect(draft.taxRate).toBeUndefined();
    expect(draft.counterpartyName).toBeUndefined();
  });

  it('không hoá đơn nào có số tiền dùng được: dùng tiền của biên lai, hoá đơn vẫn thêm với ô tiền trống', () => {
    const lowTotal = doc({ ...INVOICE, totalPayment: v('1.080.000', 1, 'text', false) });
    const transfer = doc({ sellerName: v('VẬN TẢI AN PHÁT'), totalPayment: v('1.080.000') }, 'receipt', 'f2');
    const { draft } = invoiceDraft([lowTotal, transfer]);
    expect(draft.lines).toEqual([{ description: 'VẬN TẢI AN PHÁT', quantity: 1, unitAmount: 1_080_000 }]);
    expect(draft.counterpartyName).toBe('Công ty TNHH Vận tải An Phát');
    expect(draft.invoices).toEqual([expect.objectContaining({ invoiceNo: '0000123', amount: 0 })]);
  });

  it('hai bản của cùng hoá đơn: lấy ô có độ tin cậy cao hơn, không chỉ bản đọc trước', () => {
    const blurry = doc({ ...INVOICE, sellerTaxCode: v('x', 1, 'text', false), totalPayment: v('1', 1, 'text', false) }, 'vat-invoice', 'f1');
    const clear = doc({ ...INVOICE, sellerTaxCode: v('x', 1, 'text', false) }, 'vat-invoice', 'f2');
    const { draft, marks } = invoiceDraft([blurry, clear]);
    expect(draft.lines).toEqual([{ description: 'Cước vận chuyển tháng 11', quantity: 1, unitAmount: 1_080_000 }]);
    expect(draft.invoices).toEqual([expect.objectContaining({ invoiceNo: '0000123', amount: 1_080_000 })]);
    expect(marks.invoices[0].uncertain).toBe(false);
    // Bản đọc trước là ảnh (medium), bản sau là lớp chữ (high): dùng bản sau.
    const image = Object.fromEntries(Object.entries(INVOICE).map(([name, value]) => [name, { ...value, source: 'image' as const }]));
    expect(invoiceDraft([doc(image, 'vat-invoice', 'f1'), doc(INVOICE, 'vat-invoice', 'f2')]).marks.lines[0]).toMatchObject({ fileKey: 'f2', uncertain: false });
  });

  it('hai bên bán khác nhau cùng tổng tiền, một bản không đọc được số: hai khoản', () => {
    const other = doc(
      { ...INVOICE, invoiceNo: v('?', 1, 'image', false), sellerName: v('Công ty CP Bình Minh'), sellerTaxCode: v('0309999999') },
      'vat-invoice',
      'f2',
    );
    expect(invoiceDraft([doc(INVOICE), other]).draft.lines).toHaveLength(2);
  });

  it('cùng số hoá đơn, thiếu mã số thuế, cùng tên bên bán nhưng khác tiền: một hoá đơn', () => {
    const noTax = { ...INVOICE, sellerTaxCode: v('x', 1, 'text', false) };
    const other = doc({ ...noTax, amountBeforeTax: v('500.000'), vatAmount: v('40.000'), totalPayment: v('540.000'), sellerName: v('CTY VẬN TẢI AN PHÁT') }, 'vat-invoice', 'f2');
    const { draft } = invoiceDraft([doc(noTax), other]);
    expect(draft.invoices).toHaveLength(1);
    expect(draft.lines).toHaveLength(1);
  });

  it('hoá đơn không đọc được số: trùng với hoá đơn cùng bên bán và cùng tổng tiền thì chỉ tính một lần', () => {
    const blurry = doc({ ...INVOICE, invoiceNo: v('0000123', 1, 'image', false) }, 'vat-invoice', 'f1', 'anh.jpg');
    const both = invoiceDraft([blurry, doc(INVOICE, 'vat-invoice', 'f2')]);
    expect(both.draft.lines).toHaveLength(1);
    expect(both.draft.invoices).toHaveLength(1);
    // Cùng bên bán nhưng khác tổng: hai khoản.
    const other = doc({ ...INVOICE, invoiceNo: v('9', 1, 'image', false), amountBeforeTax: v('500.000'), vatAmount: v('40.000'), totalPayment: v('540.000') }, 'vat-invoice', 'f3');
    expect(invoiceDraft([doc(INVOICE), other]).draft.lines).toHaveLength(2);
  });

  it('cùng số hoá đơn, khác bên bán, một bên không đọc được mã số thuế: hai hoá đơn khác nhau', () => {
    const first = doc({ ...INVOICE, invoiceNo: v('00000012'), sellerTaxCode: v('01O1', 1, 'text', false) }, 'vat-invoice', 'f1');
    const second = doc(
      { ...INVOICE, invoiceNo: v('12'), sellerName: v('Công ty CP Bình Minh'), sellerTaxCode: v('0309999999'), amountBeforeTax: v('2.000.000'), vatAmount: v('160.000'), totalPayment: v('2.160.000') },
      'vat-invoice',
      'f2',
    );
    const { draft } = invoiceDraft([first, second]);
    expect(draft.lines).toHaveLength(2);
    expect(draft.invoices).toHaveLength(2);
  });

  it('thuế suất chỉ điền khi mọi chứng từ là hoá đơn cùng một mức > 0', () => {
    const second = { ...INVOICE, invoiceNo: v('456') };
    expect(invoiceDraft([doc(INVOICE), doc(second, 'vat-invoice', 'f2')]).draft.taxRate).toBe(8);
    expect(invoiceDraft([doc(INVOICE), doc({ ...second, vatRate: v('10%') }, 'vat-invoice', 'f2')]).draft.taxRate).toBeUndefined();
    expect(invoiceDraft([doc({ ...INVOICE, vatRate: v('KCT') })]).draft.taxRate).toBeUndefined();
    expect(invoiceDraft([doc({ ...INVOICE, vatRate: v('0%') })]).draft.taxRate).toBeUndefined();
    // Biên lai không khớp tiền hoá đơn là khoản chi riêng: tổng phiếu không chỉ gồm hàng chịu thuế.
    const receipt = doc({ sellerName: v('Công ty TNHH Vận tải An Phát'), totalPayment: v('540.000') }, 'receipt', 'f2');
    expect(invoiceDraft([doc(INVOICE), receipt]).draft.taxRate).toBeUndefined();
  });

  it('khung hỏng từ Trợ lý: không ném lỗi, không điền gì', () => {
    const broken = [
      null,
      { kind: 5 },
      { kind: 'vat-invoice', fields: null },
      { kind: 'vat-invoice', fields: { totalPayment: { text: 7 }, invoiceNo: 'abc' } },
      { kind: 'receipt', fields: { totalPayment: { text: '540.000', page: 'x', quote: null, source: 'text', found: true } } },
    ] as unknown as InvoiceFillDocument[];
    const { draft, marks } = invoiceDraft(broken);
    expect(draft).toEqual({ lines: [{ description: '', quantity: 1, unitAmount: 540_000 }] });
    expect(marks.lines[0]).toMatchObject({ page: 1, quote: '' });
  });
});

/* -------------------------------- fillEmpty -------------------------------- */

interface Form extends InvoiceFillForm {
  voucherDate: string;
  reasonId: string;
  accountId: string;
  allocProjectId: string;
}
const blank = (): Form => ({
  voucherDate: '2026-12-07',
  reasonId: '',
  accountId: '',
  allocProjectId: '',
  content: '',
  counterpartyName: '',
  taxIncluded: false,
  taxRate: 0,
  lines: [{ key: 1, description: '', quantity: 1, unitAmount: 0 }],
  invoices: [],
});
const mark = (fileKey = 'f1', page = 1): InvoiceFillMark => ({ fileKey, fileName: `${fileKey}.pdf`, page, quote: 'trích', uncertain: false });
const marks = (lines = 1, invoices = 1, fileKey = 'f1'): InvoiceDraftMarks => ({
  content: mark(fileKey),
  counterpartyName: mark(fileKey),
  taxRate: mark(fileKey),
  lines: Array.from({ length: lines }, () => mark(fileKey, 2)),
  invoices: Array.from({ length: invoices }, () => mark(fileKey)),
});
const line = (key: number, unitAmount: number, description = `Dòng ${key}`) => ({ key, description, quantity: 1, unitAmount });
const invoice = (key: number, invoiceNo: string, taxCode = '0101234567', amount = 100) => ({ key, invoiceNo, invoiceDate: '', taxCode, amount });

describe('fillEmpty', () => {
  const patch = {
    content: 'Cước vận chuyển',
    counterpartyName: 'An Phát',
    taxIncluded: true,
    taxRate: 8,
    lines: [line(11, 1_080_000)],
    invoices: [invoice(21, '0000123')],
    voucherDate: '2026-12-01',
    reasonId: 'r9',
    accountId: 'a9',
  } as Partial<InvoiceFillForm>;

  it('form trống: điền mọi ô, đặt luôn "Bao gồm thuế"; ghi dấu ô do Trợ lý điền', () => {
    const { form, owned } = fillEmpty(blank(), patch, {}, marks());
    expect(form).toMatchObject({
      content: 'Cước vận chuyển',
      counterpartyName: 'An Phát',
      taxIncluded: true,
      taxRate: 8,
      lines: [line(11, 1_080_000)],
      invoices: [invoice(21, '0000123')],
    });
    expect(owned.content?.mark).toEqual(mark());
    expect(owned.lines?.marks).toEqual([mark('f1', 2)]);
    expect(owned.invoices?.map((item) => item.row.key)).toEqual([21]);
  });

  it('không bao giờ đụng ngày chi, lý do, tài khoản, dự án', () => {
    const { form } = fillEmpty(blank(), patch, {}, marks());
    expect(form).toMatchObject({ voucherDate: '2026-12-07', reasonId: '', accountId: '', allocProjectId: '' });
  });

  it('chỉ điền ô trống: ô đã gõ trước khi kết quả về giữ nguyên', () => {
    const typed = { ...blank(), content: 'Chi cước xe', counterpartyName: ' Anh Bình ', taxIncluded: true, taxRate: 10 };
    const { form, owned } = fillEmpty(typed, patch, {}, marks());
    expect(form).toMatchObject({ content: 'Chi cước xe', counterpartyName: ' Anh Bình ', taxIncluded: true, taxRate: 10 });
    expect(owned.content).toBeUndefined();
    expect(owned.counterpartyName).toBeUndefined();
    expect(owned.taxRate).toBeUndefined();
    // Bỏ "Bao gồm thuế" nhưng còn số cũ, hay bật "Bao gồm thuế" với thuế suất 0: chưa phải trống.
    expect(fillEmpty({ ...blank(), taxRate: 5 }, patch, {}, marks()).form).toMatchObject({ taxIncluded: false, taxRate: 5 });
    expect(fillEmpty({ ...blank(), taxIncluded: true }, patch, {}, marks()).form).toMatchObject({ taxIncluded: true, taxRate: 0 });
  });

  it('dòng chi tiết còn nguyên thì thay; người dùng đã gõ thì giữ', () => {
    expect(fillEmpty({ ...blank(), lines: [{ key: 1, description: '', quantity: 3, unitAmount: 0 }] }, patch, {}, marks()).form.lines).toEqual([
      line(11, 1_080_000),
    ]);
    const typed = { ...blank(), lines: [line(1, 50_000, 'Tiền xăng')] };
    const { form, owned } = fillEmpty(typed, patch, {}, marks());
    expect(form.lines).toEqual([line(1, 50_000, 'Tiền xăng')]);
    expect(owned.lines).toBeUndefined();
    const two = { ...blank(), lines: [line(1, 0, ''), line(2, 0, '')] };
    expect(fillEmpty(two, patch, {}, marks()).form.lines).toEqual(two.lines);
  });

  it('dòng do Trợ lý điền, chưa sửa: đọc thêm tệp thứ hai thì thay bằng dòng của mọi chứng từ', () => {
    const first = fillEmpty(blank(), patch, {}, marks());
    const both = { ...patch, lines: [line(31, 1_080_000), line(32, 540_000)] };
    const second = fillEmpty(first.form, both, first.owned, { ...marks(2, 1, 'f2'), lines: [mark('f1', 2), mark('f2', 1)] });
    expect(second.form.lines).toEqual([line(31, 1_080_000), line(32, 540_000)]);
    expect(second.owned.lines?.marks.map((item) => item?.fileKey)).toEqual(['f1', 'f2']);

    // Đã sửa một dòng do Trợ lý điền: dòng thành của người dùng, không thay nữa.
    const edited = { ...first.form, lines: [{ ...first.form.lines[0], unitAmount: 1_000_000 }] };
    expect(fillEmpty(edited, both, first.owned, marks(2)).form.lines).toEqual(edited.lines);
  });

  it('hoá đơn: luôn thêm hoá đơn chưa có, so số đã chuẩn hoá và mã số thuế; không sửa, không xoá dòng có sẵn', () => {
    const existing = { ...blank(), invoices: [invoice(1, '123', '0101234567', 7)] };
    const more = { invoices: [invoice(21, '0000123'), invoice(22, '456'), invoice(23, '123', '0309999999')] };
    const { form } = fillEmpty(existing, more, {}, marks(0, 3));
    expect(form.invoices).toEqual([invoice(1, '123', '0101234567', 7), invoice(22, '456'), invoice(23, '123', '0309999999')]);
    // Dòng có sẵn chưa ghi mã số thuế: coi là cùng hoá đơn, không thêm trùng.
    // Dòng có sẵn chưa ghi mã số thuế: cùng số và cùng số tiền mới coi là một; khác tiền thì là hoá đơn của bên khác.
    const noTax = { ...blank(), invoices: [invoice(1, ' 0123 ', '', 100)] };
    expect(fillEmpty(noTax, { invoices: [invoice(21, '123')] }, {}, marks(0, 1)).form.invoices).toEqual(noTax.invoices);
    const otherAmount = { ...blank(), invoices: [invoice(1, ' 0123 ', '', 7)] };
    expect(fillEmpty(otherAmount, { invoices: [invoice(21, '123')] }, {}, marks(0, 1)).form.invoices).toHaveLength(2);
  });

  it('hoá đơn người dùng đã xoá không bị thêm lại ở lần đọc sau', () => {
    const first = fillEmpty(blank(), patch, {}, marks());
    const removed = { ...first.form, invoices: [] };
    const again = fillEmpty(removed, { ...patch, invoices: [invoice(41, '123'), invoice(42, '789')] }, first.owned, marks(1, 2, 'f2'));
    expect(again.form.invoices).toEqual([invoice(42, '789')]);
  });
});

describe('liveOwned và dropFileMarks', () => {
  const filled = () => fillEmpty(blank(), { content: 'A', counterpartyName: 'B', taxRate: 8, lines: [line(11, 10)], invoices: [invoice(21, '1')] }, {}, marks());

  it('người dùng sửa ô thì ô đó mất dấu', () => {
    const { form, owned } = filled();
    expect(Object.keys(liveOwned(form, owned)).sort()).toEqual(['content', 'counterpartyName', 'invoices', 'lines', 'offered', 'taxRate']);
    const edited: Form = {
      ...form,
      content: 'A sửa',
      counterpartyName: 'B',
      taxIncluded: false,
      lines: [{ ...form.lines[0], description: 'khác' }],
      invoices: [{ ...form.invoices[0], amount: 99 }],
    };
    const live = liveOwned(edited, owned);
    expect(live.content).toBeUndefined();
    expect(live.counterpartyName?.value).toBe('B');
    expect(live.taxRate).toBeUndefined();
    expect(live.lines).toBeUndefined();
    expect(live.invoices).toEqual([]);
  });

  it('gỡ tệp: bỏ dấu của tệp đó, giữ giá trị; dòng chi tiết không còn bị thay ở lần đọc sau', () => {
    const { form, owned } = filled();
    const dropped: InvoiceFillOwned = dropFileMarks(owned, 'f1');
    const live = liveOwned(form, dropped);
    expect(live.content).toBeUndefined();
    expect(live.invoices).toEqual([]);
    expect(live.lines?.marks).toEqual([null]);
    const next = fillEmpty(form, { lines: [line(51, 999)] }, dropped, marks(1, 0, 'f2'));
    expect(next.form.lines).toEqual([line(11, 10)]);
    expect(dropFileMarks(owned, 'f9')).toEqual(owned);
  });
});

/* -------- Đọc từng tệp rồi gộp, đúng như applyInvoices của form (assistantPatch + fillEmpty) -------- */

describe('đọc nhiều tệp lần lượt', () => {
  interface Filled extends Form {
    owned?: InvoiceFillOwned;
  }
  const read = (form: Filled, documents: InvoiceFillDocument[]): Filled => {
    const { draft, marks: draftMarks } = invoiceDraft(documents);
    const patch = assistantPatch(draft, { reasonId: [], accountId: [], allocation: [] });
    const filled = fillEmpty(form, patch as Partial<InvoiceFillForm>, form.owned, draftMarks);
    return { ...filled.form, owned: filled.owned };
  };
  const total = (form: Form) => form.lines.reduce((sum, item) => sum + item.quantity * item.unitAmount, 0);
  const SECOND = {
    ...INVOICE,
    invoiceNo: v('77'),
    sellerName: v('Công ty CP Bình Minh'),
    sellerTaxCode: v('0309999999'),
    itemsSummary: v('Xăng dầu'),
    vatRate: v('10%'),
    amountBeforeTax: v('2.000.000'),
    vatAmount: v('200.000'),
    totalPayment: v('2.200.000'),
  };

  it('tệp sau làm bản gộp không còn thuế suất, người nhận chung: ô Trợ lý điền mà chưa sửa trả về như trước khi điền', () => {
    const documents = [doc(INVOICE, 'vat-invoice', 'f1')];
    let form = read(blank(), documents);
    expect(form).toMatchObject({ taxIncluded: true, taxRate: 8, counterpartyName: 'Công ty TNHH Vận tải An Phát' });
    documents.push(doc(SECOND, 'vat-invoice', 'f2'));
    form = read(form, documents);
    expect(form).toMatchObject({ taxIncluded: false, taxRate: 0, counterpartyName: '', content: 'Cước vận chuyển tháng 11' });
    expect(total(form)).toBe(3_280_000);
    expect(form.invoices).toHaveLength(2);
    const live = liveOwned(form, form.owned);
    expect(live.taxRate).toBeUndefined();
    expect(live.counterpartyName).toBeUndefined();
  });

  it('ô người dùng đã sửa thì không bị trả về', () => {
    const documents = [doc(INVOICE, 'vat-invoice', 'f1')];
    let form = read(blank(), documents);
    form = { ...form, counterpartyName: 'An Phát (đã sửa)', taxRate: 10 };
    documents.push(doc(SECOND, 'vat-invoice', 'f2'));
    form = read(form, documents);
    expect(form).toMatchObject({ taxIncluded: true, taxRate: 10, counterpartyName: 'An Phát (đã sửa)' });
  });

  it('hoá đơn 10% rồi biên lai không liên quan: thuế suất Trợ lý điền trả về 0, biên lai thành dòng chi', () => {
    const documents = [doc(INVOICE, 'vat-invoice', 'f1')];
    let form = read(blank(), documents);
    documents.push(doc({ sellerName: v('Nguyễn Văn B'), totalPayment: v('500.000') }, 'receipt', 'f2'));
    form = read(form, documents);
    expect(form).toMatchObject({ taxIncluded: false, taxRate: 0, counterpartyName: '' });
    expect(total(form)).toBe(1_580_000);
  });

  it('biên lai trước, chuyển khoản đó là của hoá đơn đọc sau: dòng và người nhận thay theo hoá đơn', () => {
    const documents = [doc({ sellerName: v('Vận tải An Phát'), totalPayment: v('1.080.000') }, 'receipt', 'f1')];
    let form = read(blank(), documents);
    expect(form).toMatchObject({ counterpartyName: 'Vận tải An Phát', taxIncluded: false });
    documents.push(doc(INVOICE, 'vat-invoice', 'f2'));
    form = read(form, documents);
    expect(form).toMatchObject({ counterpartyName: 'Công ty TNHH Vận tải An Phát', taxIncluded: true, taxRate: 8 });
    expect(total(form)).toBe(1_080_000);
    expect(form.lines).toHaveLength(1);
  });

  it('biên lai trước, hoá đơn sau không đọc được tổng tiền: giữ dòng của biên lai', () => {
    const documents = [doc({ sellerName: v('Nguyễn Văn B'), totalPayment: v('500.000') }, 'receipt', 'f1')];
    let form = read(blank(), documents);
    documents.push(doc({ ...INVOICE, totalPayment: v('1.080.000', 1, 'text', false) }, 'vat-invoice', 'f2'));
    form = read(form, documents);
    expect(total(form)).toBe(500_000);
    expect(form.invoices).toHaveLength(1);
  });

  it('bản gộp mới không còn dòng nào: dòng do Trợ lý điền trả về dòng trống ban đầu', () => {
    const start = blank();
    const first = fillEmpty(start, { lines: [line(11, 500_000)] }, {}, marks(1, 0));
    expect(first.form.lines).toEqual([line(11, 500_000)]);
    expect(fillEmpty(first.form, {}, first.owned, marks(0, 0)).form.lines).toEqual(start.lines);
  });

  it('người lập đã gõ số hoá đơn (chưa có mã số thuế, chưa có tiền): không thêm trùng', () => {
    const typed = { ...blank(), invoices: [invoice(5, '123', '', 0)] };
    const form = read(typed, [doc(INVOICE, 'vat-invoice', 'f1')]);
    expect(form.invoices).toEqual([invoice(5, '123', '', 0)]);
  });

  it('hoá đơn Trợ lý thêm (chưa có tiền) mà người lập đã xoá: đọc thêm tệp có tiền cũng không thêm lại', () => {
    const noTax = { ...INVOICE, sellerTaxCode: v('x', 1, 'text', false) };
    const documents = [doc({ ...noTax, totalPayment: v('1', 1, 'text', false) }, 'vat-invoice', 'f1')];
    let form = read(blank(), documents);
    expect(form.invoices).toHaveLength(1);
    form = { ...form, invoices: [] };
    documents.push(doc(noTax, 'vat-invoice', 'f2'));
    form = read(form, documents);
    expect(form.invoices).toEqual([]);
    expect(total(form)).toBe(1_080_000);
  });
});
