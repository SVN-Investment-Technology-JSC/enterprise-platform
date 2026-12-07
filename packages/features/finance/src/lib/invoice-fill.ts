import {
  financeDocumentConfidence,
  normalizeInvoiceNo,
  normalizeTaxCode,
  parsePercent,
  parseVnDate,
  parseVnMoney,
  type FinanceExtractDocument,
  type FinanceExtractValue,
} from '@enterprise-platform/contracts-finance';

/**
 * Điền form phiếu chi từ hoá đơn Trợ lý vừa đọc. Trợ lý chỉ chép chữ; mã ở đây đổi ra số, ngày, chọn ô nào được điền và chỉ
 * điền ô còn trống. Không bao giờ đụng ngày chi, lý do, tài khoản, dự án: các ô đó cần ý của người lập.
 */

/** Chứng từ đọc từ một tệp đang chờ của form. `fileKey` do form cấp cho mỗi tệp, để gỡ dấu khi gỡ tệp. */
export interface InvoiceFillDocument extends FinanceExtractDocument {
  readonly fileKey: string;
  readonly fileName: string;
}

/** Nguồn của một ô Trợ lý điền, hiện trong tooltip. */
export interface InvoiceFillMark {
  readonly fileKey: string;
  readonly fileName: string;
  readonly page: number;
  readonly quote: string;
  /** Số tiền đọc từ ảnh (độ tin cậy medium): người lập phải kiểm, biểu tượng màu hổ phách. */
  readonly uncertain: boolean;
}

/** Nguồn của từng ô trong bản nháp; `lines[i]`, `invoices[i]` ứng với dòng cùng vị trí. */
export interface InvoiceDraftMarks {
  readonly content?: InvoiceFillMark;
  readonly counterpartyName?: InvoiceFillMark;
  readonly taxRate?: InvoiceFillMark;
  readonly lines: readonly InvoiceFillMark[];
  readonly invoices: readonly InvoiceFillMark[];
}

export interface InvoiceDraft {
  /** Cùng dạng draft của `voucherDraft` (`FINANCE_ASSISTANT_ACTIONS`), để `assistantPatch` chuẩn hoá. */
  readonly draft: Record<string, unknown>;
  readonly marks: InvoiceDraftMarks;
}

const INVOICE_KINDS: ReadonlySet<string> = new Set(['vat-invoice', 'sales-invoice']);
const RECEIPT_KIND = 'receipt';
const MAX_DESCRIPTION = 200;
const MAX_CONTENT = 500;
const MAX_COUNTERPARTY = 255;
const MAX_QUOTE = 160;

interface Usable {
  readonly text: string;
  readonly mark: InvoiceFillMark;
}

/** Ô đạt mức medium trở lên của một chứng từ; ô low hay sai khung là không có. */
function reader(document: InvoiceFillDocument) {
  const levels = financeDocumentConfidence(document);
  const fields: Readonly<Record<string, FinanceExtractValue>> = document.fields;
  return (name: string, money = false): Usable | undefined => {
    const level = levels[name];
    if (level !== 'high' && level !== 'medium') return undefined;
    const value = fields[name];
    return {
      text: value.text.trim(),
      mark: {
        fileKey: document.fileKey,
        fileName: document.fileName,
        page: Number.isInteger(value.page) && value.page > 0 ? value.page : 1,
        quote: typeof value.quote === 'string' ? value.quote.slice(0, MAX_QUOTE) : '',
        uncertain: money && level === 'medium',
      },
    };
  };
}

/** Tên bên bán để so: bỏ dấu, chữ thường, bỏ dấu câu và các chữ chỉ loại hình doanh nghiệp. */
function sellerNameKey(name: string): string {
  return ` ${name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')} `
    .replace(/ (cong ty|cty|tnhh|trach nhiem huu han|co phan|cp|mtv|mot thanh vien|chi nhanh|dntn)(?= )/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const taxKey = (taxCode: string) => normalizeTaxCode(taxCode) ?? taxCode.trim();
/**
 * Cùng một hoá đơn: cùng số đã chuẩn hoá và cùng mã số thuế; một bên chưa ghi (hay chưa đọc được) mã số thuế
 * thì coi như cùng. Dùng chung khi bỏ trùng giữa các tệp và khi thêm vào form, để tổng tiền không bị nhân đôi.
 */
const sameInvoice = (a: { invoiceNo: string; taxCode: string }, b: { invoiceNo: string; taxCode: string }) => {
  const number = normalizeInvoiceNo(a.invoiceNo);
  const [taxA, taxB] = [taxKey(a.taxCode), taxKey(b.taxCode)];
  return number !== '' && number === normalizeInvoiceNo(b.invoiceNo) && (taxA === '' || taxB === '' || taxA === taxB);
};

interface Seller {
  readonly name?: Usable;
  readonly taxCode: string | null;
}
const sameSeller = (a: Seller, b: Seller) =>
  (a.taxCode !== null && a.taxCode === b.taxCode) ||
  (a.name !== undefined && b.name !== undefined && sellerNameKey(a.name.text) !== '' && sellerNameKey(a.name.text) === sellerNameKey(b.name.text));

/**
 * Bản nháp từ mọi chứng từ đã đọc ở form (nhiều tệp). Chỉ dùng ô mức medium trở lên; giấy tờ loại `other` bị bỏ; cùng một
 * hoá đơn (`sameInvoice`) đọc ở hai tệp chỉ tính một lần.
 * - `invoices`: mỗi hoá đơn có số một dòng; `lines`: mỗi hoá đơn hay biên lai có tổng thanh toán một dòng, quantity 1.
 * - `counterpartyName`: chỉ khi mọi chứng từ cùng một bên bán. `content`: tên hàng của chứng từ đầu.
 * - `taxRate`: chỉ khi mọi chứng từ là hoá đơn cùng một mức thuế > 0 (có biên lai thì tổng phiếu không chỉ gồm hàng chịu thuế).
 */
export function invoiceDraft(documents: readonly InvoiceFillDocument[]): InvoiceDraft {
  const seen: { invoiceNo: string; taxCode: string }[] = [];
  const read = documents
    .filter((document) => typeof document?.kind === 'string' && (INVOICE_KINDS.has(document.kind) || document.kind === RECEIPT_KIND))
    .map((document) => ({ invoice: INVOICE_KINDS.has(document.kind), field: reader(document) }))
    .filter(({ invoice, field }) => {
      const number = invoice ? field('invoiceNo') : undefined;
      if (!number) return true;
      const key = { invoiceNo: number.text, taxCode: normalizeTaxCode(field('sellerTaxCode')?.text ?? '') ?? '' };
      if (seen.some((other) => sameInvoice(key, other))) return false;
      seen.push(key);
      return true;
    });

  const draft: Record<string, unknown> = {};
  const lineMarks: InvoiceFillMark[] = [];
  const invoiceMarks: InvoiceFillMark[] = [];
  const marks: { -readonly [K in keyof InvoiceDraftMarks]: InvoiceDraftMarks[K] } = { lines: lineMarks, invoices: invoiceMarks };

  const content = read[0]?.field('itemsSummary');
  if (content) {
    draft.content = content.text.slice(0, MAX_CONTENT);
    marks.content = content.mark;
  }

  const sellers: Seller[] = read.map(({ field }) => ({
    name: field('sellerName'),
    taxCode: normalizeTaxCode(field('sellerTaxCode')?.text ?? ''),
  }));
  const seller = sellers[0]?.name;
  if (seller && sellers.every((item) => item.name && sameSeller(item, sellers[0]))) {
    draft.counterpartyName = seller.text.slice(0, MAX_COUNTERPARTY);
    marks.counterpartyName = seller.mark;
  }

  const rates = read.map(({ invoice, field }) => {
    const rate = invoice ? field('vatRate') : undefined;
    return rate ? { rate: parsePercent(rate.text), mark: rate.mark } : undefined;
  });
  const firstRate = rates[0];
  if (firstRate?.rate && rates.every((item) => item?.rate === firstRate.rate)) {
    draft.taxRate = firstRate.rate;
    marks.taxRate = firstRate.mark;
  }

  const lines: Record<string, unknown>[] = [];
  const invoices: Record<string, unknown>[] = [];
  for (const { invoice, field } of read) {
    const total = field('totalPayment', true);
    const amount = total ? parseVnMoney(total.text) : null;
    if (total && amount !== null && amount > 0) {
      const description = (field('itemsSummary') ?? field('sellerName'))?.text.slice(0, MAX_DESCRIPTION) ?? '';
      lines.push({ description, quantity: 1, unitAmount: amount });
      lineMarks.push(total.mark);
    }
    const number = invoice ? field('invoiceNo') : undefined;
    if (number) {
      const date = field('invoiceDate');
      const taxCode = field('sellerTaxCode');
      invoices.push({
        invoiceNo: number.text,
        invoiceDate: date ? (parseVnDate(date.text) ?? '') : '',
        taxCode: taxCode ? (normalizeTaxCode(taxCode.text) ?? '') : '',
        amount: amount ?? 0,
      });
      invoiceMarks.push({ ...number.mark, uncertain: Boolean(total?.mark.uncertain) });
    }
  }
  if (lines.length) draft.lines = lines;
  if (invoices.length) draft.invoices = invoices;
  return { draft, marks };
}

/* ------------------------------- Gộp vào form ------------------------------- */

export interface InvoiceFillLine {
  key: number;
  description: string;
  quantity: number;
  unitAmount: number;
}
export interface InvoiceFillInvoice {
  key: number;
  invoiceNo: string;
  invoiceDate: string;
  taxCode: string;
  amount: number;
}
/** Các ô của form phiếu mà Trợ lý được điền. */
export interface InvoiceFillForm {
  content: string;
  counterpartyName: string;
  taxIncluded: boolean;
  taxRate: number;
  lines: InvoiceFillLine[];
  invoices: InvoiceFillInvoice[];
}

interface Owned<TValue> {
  readonly value: TValue;
  readonly mark: InvoiceFillMark;
}
/**
 * Ô do Trợ lý điền, kèm giá trị lúc điền: ô người dùng sửa khác giá trị này là của người dùng (mất dấu, không bị thay).
 * `offered` là các hoá đơn đã từng thêm, để hoá đơn người dùng xoá không bị thêm lại.
 */
export interface InvoiceFillOwned {
  readonly content?: Owned<string>;
  readonly counterpartyName?: Owned<string>;
  readonly taxRate?: Owned<number>;
  /** `marks[i]` là null khi tệp của dòng đã bị gỡ: giữ giá trị, mất dấu, và các dòng không còn được thay. */
  readonly lines?: { readonly rows: readonly InvoiceFillLine[]; readonly marks: readonly (InvoiceFillMark | null)[] };
  readonly invoices?: readonly { readonly row: InvoiceFillInvoice; readonly mark: InvoiceFillMark }[];
  readonly offered?: readonly { readonly invoiceNo: string; readonly taxCode: string }[];
}

const sameLine = (a: InvoiceFillLine, b: InvoiceFillLine) =>
  a.key === b.key && a.description === b.description && a.quantity === b.quantity && a.unitAmount === b.unitAmount;
const sameRow = (a: InvoiceFillInvoice, b: InvoiceFillInvoice) =>
  a.key === b.key && a.invoiceNo === b.invoiceNo && a.invoiceDate === b.invoiceDate && a.taxCode === b.taxCode && a.amount === b.amount;

/** Phần dấu còn đúng với form hiện tại: ô người dùng đã sửa thì bỏ. */
export function liveOwned(form: InvoiceFillForm, owned: InvoiceFillOwned | undefined): InvoiceFillOwned {
  if (!owned) return {};
  const lines = owned.lines;
  return {
    ...(owned.content && form.content === owned.content.value ? { content: owned.content } : {}),
    ...(owned.counterpartyName && form.counterpartyName === owned.counterpartyName.value ? { counterpartyName: owned.counterpartyName } : {}),
    ...(owned.taxRate && form.taxIncluded && form.taxRate === owned.taxRate.value ? { taxRate: owned.taxRate } : {}),
    ...(lines && lines.rows.length === form.lines.length && lines.rows.every((row, i) => sameLine(row, form.lines[i])) ? { lines } : {}),
    ...(owned.invoices
      ? { invoices: owned.invoices.filter(({ row }) => form.invoices.some((current) => sameRow(row, current))) }
      : {}),
    ...(owned.offered ? { offered: owned.offered } : {}),
  };
}

/** Gỡ tệp khỏi form: bỏ dấu của tệp đó, giữ giá trị đã điền. */
export function dropFileMarks(owned: InvoiceFillOwned, fileKey: string): InvoiceFillOwned {
  const keep = <TValue>(item: Owned<TValue> | undefined) => (item && item.mark.fileKey !== fileKey ? item : undefined);
  const next: { -readonly [K in keyof InvoiceFillOwned]: InvoiceFillOwned[K] } = { ...owned };
  for (const field of ['content', 'counterpartyName'] as const) if (owned[field] && !keep(owned[field])) delete next[field];
  if (owned.taxRate && !keep(owned.taxRate)) delete next.taxRate;
  if (owned.lines?.marks.some((mark) => mark?.fileKey === fileKey))
    next.lines = { rows: owned.lines.rows, marks: owned.lines.marks.map((mark) => (mark?.fileKey === fileKey ? null : mark)) };
  if (owned.invoices?.some(({ mark }) => mark.fileKey === fileKey)) next.invoices = owned.invoices.filter(({ mark }) => mark.fileKey !== fileKey);
  return next;
}

/** Dòng chi tiết còn nguyên như lúc mở form: đúng một dòng chưa có diễn giải và số tiền. */
const pristineLines = (lines: readonly InvoiceFillLine[]) => lines.length === 1 && lines[0].description === '' && lines[0].unitAmount === 0;

/**
 * Gộp bản nháp (đã qua `assistantPatch`) vào form, chỉ điền ô trống:
 * - `content`, `counterpartyName`: khi còn trống. `taxRate`: khi chưa chọn "Bao gồm thuế" và thuế suất 0; điền thì bật luôn.
 * - `lines`: khi còn nguyên, hoặc mọi dòng do Trợ lý điền và chưa sửa; khi đó thay hết bằng dòng của mọi chứng từ đã đọc.
 * - `invoices`: luôn thêm hoá đơn chưa có và chưa từng thêm; không sửa, không xoá dòng có sẵn.
 * Các ô khác trong `patch` (ngày chi, lý do, tài khoản...) bị bỏ qua.
 */
export function fillEmpty<TForm extends InvoiceFillForm>(
  form: TForm,
  patch: Partial<InvoiceFillForm>,
  owned: InvoiceFillOwned | undefined,
  marks: InvoiceDraftMarks,
): { form: TForm; owned: InvoiceFillOwned } {
  const live = liveOwned(form, owned);
  const next: InvoiceFillForm = { ...form };
  const result: { -readonly [K in keyof InvoiceFillOwned]: InvoiceFillOwned[K] } = { ...live };

  if (patch.content && marks.content && form.content.trim() === '') {
    next.content = patch.content;
    result.content = { value: patch.content, mark: marks.content };
  }
  if (patch.counterpartyName && marks.counterpartyName && form.counterpartyName.trim() === '') {
    next.counterpartyName = patch.counterpartyName;
    result.counterpartyName = { value: patch.counterpartyName, mark: marks.counterpartyName };
  }
  if (patch.taxRate && patch.taxRate > 0 && marks.taxRate && !form.taxIncluded && form.taxRate === 0) {
    next.taxIncluded = true;
    next.taxRate = patch.taxRate;
    result.taxRate = { value: patch.taxRate, mark: marks.taxRate };
  }

  const ownedLines = live.lines !== undefined && live.lines.marks.every((mark) => mark !== null);
  if (patch.lines?.length && patch.lines.length === marks.lines.length && (pristineLines(form.lines) || ownedLines)) {
    next.lines = patch.lines;
    result.lines = { rows: patch.lines, marks: marks.lines };
  }

  const offered = [...(live.offered ?? [])];
  const added: { row: InvoiceFillInvoice; mark: InvoiceFillMark }[] = [];
  (patch.invoices ?? []).forEach((row, index) => {
    const mark = marks.invoices[index];
    if (!mark || [...form.invoices, ...added.map((item) => item.row), ...offered].some((other) => sameInvoice(row, other))) return;
    added.push({ row, mark });
  });
  if (added.length) {
    next.invoices = [...form.invoices, ...added.map((item) => item.row)];
    result.invoices = [...(live.invoices ?? []), ...added];
    result.offered = [...offered, ...added.map(({ row }) => ({ invoiceNo: row.invoiceNo, taxCode: row.taxCode }))];
  }
  return { form: next as TForm, owned: result };
}
