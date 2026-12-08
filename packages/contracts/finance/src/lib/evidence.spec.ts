import type { AssistantExtractDocument, AssistantExtractValue } from '@enterprise-platform/contracts-assistant';
import {
  financeDocumentConfidence,
  financeExtractConfidence,
  normalizeInvoiceNo,
  normalizeTaxCode,
  parsePercent,
  parseVnDate,
  parseVnMoney,
  sameMoney,
} from './evidence.js';

const value = (text: string, source: AssistantExtractValue['source'] = 'text', found = true): AssistantExtractValue => ({
  text,
  page: 1,
  quote: text,
  source,
  found,
});

describe('parseVnMoney', () => {
  it.each([
    ['12.345.000', 12_345_000],
    ['12,345,000', 12_345_000],
    ['1.234.567,50', 1_234_567.5],
    ['1,234,567.50', 1_234_567.5],
    ['1,5', 1.5],
    ['100.00', 100],
    ['1.234', 1234],
    ['0', 0],
    ['540000', 540_000],
    ['12.345.000 đ', 12_345_000],
    ['12.345.000đ', 12_345_000],
    ['12.345.000 đồng', 12_345_000],
    ['12.345.000 VNĐ', 12_345_000],
    ['12.345.000 VND', 12_345_000],
    ['₫ 12,345,000', 12_345_000],
    ['12 345 000', 12_345_000],
    ['999.999.999.999.999', 999_999_999_999_999],
  ])('%s → %s', (text, expected) => {
    expect(parseVnMoney(text)).toBe(expected);
  });

  it.each([
    '12.34.5',
    '-500.000',
    '(500.000)',
    '1.000.000.000.000.000',
    '1.234.567.50',
    '1,234.567,89',
    '123.4567',
    '1234.567',
    '.500',
    '500.',
    '12,5,0',
    'năm trăm nghìn',
    '500 USD',
    '1,234.5.6',
    '',
    '   ',
  ])('%s → null', (text) => {
    expect(parseVnMoney(text)).toBeNull();
  });

  it('khoảng trắng chỉ được là dấu nghìn (kể cả NBSP); hai số đứng cạnh nhau không bị ghép', () => {
    expect(parseVnMoney('1 080 000')).toBe(1_080_000);
    expect(parseVnMoney('1\u202f080\u202f000 đ')).toBe(1_080_000);
    for (const text of ['80000 1080000', '12 34 5', '1 2', '1.080.000 100', '1 080 000,50', '1  080 000', '12.34,5'])
      expect(parseVnMoney(text)).toBeNull();
    expect(financeExtractConfidence({ text: '80000 1080000', page: 1, quote: '', source: 'text', found: true }, 'money')).toBe('low');
  });

  it('một dấu, theo sau 3 chữ số luôn là phân cách nghìn; tối đa 2 chữ số lẻ', () => {
    expect(parseVnMoney('1.005')).toBe(1005);
    expect(parseVnMoney('1,005')).toBe(1005);
    expect(parseVnMoney('1,25')).toBe(1.25);
    expect(parseVnMoney('1.234,567')).toBeNull();
  });

  it('dữ liệu không phải chuỗi thì null', () => {
    expect(parseVnMoney(undefined as unknown as string)).toBeNull();
    expect(parseVnMoney(12 as unknown as string)).toBeNull();
  });
});

describe('parseVnDate', () => {
  it.each([
    ['05/12/2026', '2026-12-05'],
    ['5/1/2026', '2026-01-05'],
    ['05-12-2026', '2026-12-05'],
    ['05.12.2026', '2026-12-05'],
    ['2026-12-05', '2026-12-05'],
    ['05/12/26', '2026-12-05'],
    ['Ngày 05 tháng 12 năm 2026', '2026-12-05'],
    ['ngay 5 thang 12 nam 2026', '2026-12-05'],
    ['Ngày (Date) 05 tháng (Month) 12 năm (Year) 2026', '2026-12-05'],
    ['NGÀY 29 THÁNG 02 NĂM 2028', '2028-02-29'],
    ['05/12/2026 10:30', '2026-12-05'],
    ['  05/12/2026. ', '2026-12-05'],
  ])('%s → %s', (text, expected) => {
    expect(parseVnDate(text)).toBe(expected);
  });

  it.each(['31/02/2026', '29/02/2027', '12/31/2026', '00/12/2026', '05/13/2026', '2026-13-01', '5 tháng 12', 'tháng 12/2026', '05/12', '', 'không rõ'])(
    '%s → null',
    (text) => {
      expect(parseVnDate(text)).toBeNull();
    },
  );

  it('không bao giờ đảo ngày và tháng', () => {
    expect(parseVnDate('03/04/2026')).toBe('2026-04-03');
    expect(parseVnDate('04/03/2026')).toBe('2026-03-04');
    expect(parseVnDate('13/12/2026')).toBe('2026-12-13');
  });
});

describe('normalizeTaxCode', () => {
  it.each([
    ['0101234567', '0101234567'],
    ['0101 234 567', '0101234567'],
    ['0101.234.567', '0101234567'],
    ['0101234567-001', '0101234567-001'],
    ['0101234567 - 001', '0101234567-001'],
    ['001234567890', '001234567890'],
  ])('%s → %s', (text, expected) => {
    expect(normalizeTaxCode(text)).toBe(expected);
  });

  it.each(['010123456', '01012345678', '0101234567-01', 'MST 0101234567', ''])('%s → null', (text) => {
    expect(normalizeTaxCode(text)).toBeNull();
  });
});

describe('normalizeInvoiceNo', () => {
  it('bỏ khoảng trắng, số 0 đầu, viết hoa', () => {
    expect(normalizeInvoiceNo('0000123')).toBe(normalizeInvoiceNo('123'));
    expect(normalizeInvoiceNo(' 00 0123 ')).toBe('123');
    expect(normalizeInvoiceNo('ab-0012')).toBe('AB-0012');
  });
});

describe('parsePercent', () => {
  it.each([
    ['8', 8],
    ['8%', 8],
    ['10 %', 10],
    ['0%', 0],
    ['5,5%', 5.5],
    ['100', 100],
  ])('%s → %s', (text, expected) => {
    expect(parsePercent(text)).toBe(expected);
  });

  it.each(['KCT', 'KKKNT', 'không chịu thuế', '101%', '-5%', ''])('%s → null', (text) => {
    expect(parsePercent(text)).toBeNull();
  });
});

describe('sameMoney', () => {
  it('chênh dưới 1 đồng là cùng', () => {
    expect(sameMoney(100, 100.4)).toBe(true);
    expect(sameMoney(100.4, 100)).toBe(true);
    expect(sameMoney(100, 101)).toBe(false);
    expect(sameMoney(101, 100)).toBe(false);
  });
});

describe('financeExtractConfidence', () => {
  it.each([
    ['lớp chữ, tìm thấy, đổi được', value('12.345.000'), 'money', 'high'],
    ['ảnh, tìm thấy, đổi được', value('12.345.000', 'image'), 'money', 'medium'],
    ['xml', value('12345000', 'xml'), 'money', 'high'],
    ['lớp chữ, không tìm thấy', value('12.345.000', 'text', false), 'money', 'low'],
    ['ảnh, không nằm trong câu trích', value('12.345.000', 'image', false), 'money', 'low'],
    ['không đổi ra tiền được', value('12.34.5'), 'money', 'low'],
    ['ngày không có thật', value('31/02/2026'), 'date', 'low'],
    ['ngày đúng', value('05/12/2026', 'image'), 'date', 'medium'],
    ['mã số thuế sai dạng', value('01012345'), 'taxcode', 'low'],
    ['mã số thuế đúng', value('0101234567'), 'taxcode', 'high'],
    ['thuế suất KCT', value('KCT'), 'percent', 'low'],
    ['thuế suất 8%', value('8%'), 'percent', 'high'],
    ['số hoá đơn', value('0000123'), 'code', 'high'],
    ['chữ rỗng', value('  '), 'text', 'low'],
    ['tên bên bán', value('Công ty A', 'image'), 'text', 'medium'],
  ] as const)('%s → %s', (_, extracted, type, expected) => {
    expect(financeExtractConfidence(extracted, type)).toBe(expected);
  });

  it('giá trị hỏng (agent trả sai khung) là low, không ném lỗi', () => {
    expect(financeExtractConfidence(undefined as unknown as AssistantExtractValue, 'money')).toBe('low');
    expect(financeExtractConfidence({ text: 5 } as unknown as AssistantExtractValue, 'money')).toBe('low');
    expect(financeExtractConfidence({ ...value('100'), source: 'pdf' } as unknown as AssistantExtractValue, 'money')).toBe('low');
  });
});

describe('financeDocumentConfidence', () => {
  const document = (fields: Record<string, AssistantExtractValue>): AssistantExtractDocument => ({ kind: 'vat-invoice', fields });

  it('tiền hàng + thuế = tổng thì giữ mức của từng ô', () => {
    expect(
      financeDocumentConfidence(
        document({ amountBeforeTax: value('1.000.000'), vatAmount: value('80.000', 'image'), totalPayment: value('1.080.000'), invoiceNo: value('12') }),
      ),
    ).toEqual({ amountBeforeTax: 'high', vatAmount: 'medium', totalPayment: 'high', invoiceNo: 'high' });
  });

  it('tiền hàng + thuế khác tổng thì cả ba ô tiền xuống low, ô khác giữ nguyên', () => {
    expect(
      financeDocumentConfidence(
        document({ amountBeforeTax: value('1.000.000'), vatAmount: value('80.000'), totalPayment: value('1.800.000'), invoiceNo: value('12') }),
      ),
    ).toEqual({ amountBeforeTax: 'low', vatAmount: 'low', totalPayment: 'low', invoiceNo: 'high' });
  });

  it('chênh dưới 1 đồng do làm tròn vẫn coi là khớp; thiếu một ô thì không so', () => {
    expect(
      financeDocumentConfidence(document({ amountBeforeTax: value('1.000.000,40'), vatAmount: value('80.000'), totalPayment: value('1.080.000') })),
    ).toEqual({ amountBeforeTax: 'high', vatAmount: 'high', totalPayment: 'high' });
    expect(financeDocumentConfidence(document({ vatAmount: value('80.000'), totalPayment: value('1.800.000') }))).toEqual({
      vatAmount: 'high',
      totalPayment: 'high',
    });
  });

  it('ô không khai báo bị bỏ; khung hỏng thì rỗng', () => {
    expect(financeDocumentConfidence(document({ bankAccount: value('123'), totalPayment: value('5.000') }))).toEqual({ totalPayment: 'high' });
    expect(financeDocumentConfidence({ kind: 'receipt' } as unknown as AssistantExtractDocument)).toEqual({});
  });
});
