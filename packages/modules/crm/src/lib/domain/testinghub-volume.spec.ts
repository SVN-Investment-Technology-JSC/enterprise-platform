import { buildTestinghubVolume, testinghubRejectionText, type TestinghubQuote, type TestinghubQuoteLine } from './testinghub-volume.js';

const ID = '3f0c5f0e-6a58-4a3a-9d8b-0d6f2f1f7a10';
const line = (overrides: Partial<TestinghubQuoteLine> = {}): TestinghubQuoteLine => ({
  materialCode: 'TNDK',
  materialName: 'Thí nghiệm định kỳ',
  unit: 'Gói',
  quantity: 1,
  plantName: null,
  voltageKv: null,
  deviceName: null,
  ...overrides,
});

const quote = (lines: TestinghubQuoteLine[], overrides: Partial<TestinghubQuote> = {}): TestinghubQuote => ({
  id: ID,
  code: 'BG2600037',
  status: 'DRAFT',
  quoteName: 'THỌ DEMO',
  customerName: ' Công ty  Điện lực A ',
  customerAddress: 'Đà Nẵng',
  quoteDate: '2026-12-28',
  note: null,
  totalAmount: 0,
  lines,
  ...overrides,
});

describe('buildTestinghubVolume', () => {
  it('báo giá vừa lập, chưa có dòng: phiếu khung có khách, hạng mục, số báo giá, ngày; nối bằng id báo giá', () => {
    expect(buildTestinghubVolume(quote([]))).toEqual({
      external_ref: ID,
      quote_state: 'open',
      volume_code: 'BG2600037',
      customer_name: 'Công ty Điện lực A',
      customer_address: 'Đà Nẵng',
      scope_name: 'THỌ DEMO',
      received_date: '2026-12-28',
      volume_note: null,
    });
  });

  it('dịch vụ, thiết bị (nếu có), tổng tiền và ghi chú báo giá nằm ở ghi chú phiếu', () => {
    const payload = buildTestinghubVolume(
      quote(
        [
          line({ quantity: 2 }),
          line({ materialCode: 'MBA-01', materialName: 'Đo điện trở', unit: null, quantity: 1.5, plantName: 'NMĐ Tân An', voltageKv: 22.5, deviceName: 'MBA T1' }),
        ],
        { totalAmount: 12_500_000, note: ' Làm trong tháng 1 ' },
      ),
    );
    expect(payload.volume_note).toBe(
      [
        '1. Thí nghiệm định kỳ (TNDK): 2 Gói',
        '2. Đo điện trở (MBA-01): 1,5 – NMĐ Tân An · 22,5 kV · MBA T1',
        'Tổng tiền: 12.500.000 đ',
        'Ghi chú báo giá: Làm trong tháng 1',
      ].join('\n'),
    );
    expect(payload).not.toHaveProperty('devices');
    expect(payload).not.toHaveProperty('in_charge_name');
  });

  it('không có tên báo giá thì hạng mục là "Báo giá <mã>"', () => {
    expect(buildTestinghubVolume(quote([], { quoteName: '  ' })).scope_name).toBe('Báo giá BG2600037');
  });

  it('quá 100 dòng: ghi 100 dòng đầu và số dòng còn lại', () => {
    const rows = (buildTestinghubVolume(quote(Array.from({ length: 130 }, () => line()))).volume_note ?? '').split('\n');
    expect(rows).toHaveLength(102);
    expect(rows[100]).toBe('Còn 30 dòng khác trên báo giá');
  });

  it('chỉ khách từ chối mới là declined', () => {
    expect(buildTestinghubVolume(quote([], { status: 'DECLINED' })).quote_state).toBe('declined');
    for (const status of ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'SENT', 'ACCEPTED', 'EXPIRED'] as const) {
      expect(buildTestinghubVolume(quote([], { status })).quote_state).toBe('open');
    }
  });
});

describe('testinghubRejectionText', () => {
  it('ghi lại lỗi Testinghub trả về', () => {
    expect(testinghubRejectionText(['customer_name should not be empty'])).toBe('Testinghub từ chối phiếu: customer_name should not be empty.');
    expect(testinghubRejectionText(undefined)).toBe('Testinghub từ chối phiếu: không rõ lý do.');
  });
});
