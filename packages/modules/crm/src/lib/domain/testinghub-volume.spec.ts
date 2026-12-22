import {
  buildTestinghubVolume,
  orderDiscountPercent,
  TestinghubPayloadError,
  testinghubRejectionText,
  type TestinghubQuote,
  type TestinghubQuoteLine,
} from './testinghub-volume.js';

const line = (overrides: Partial<TestinghubQuoteLine> = {}): TestinghubQuoteLine => ({
  materialCode: 'MBA-01',
  materialName: 'Đo điện trở cách điện',
  quantity: 1,
  unitPrice: 1_000_000,
  lineAmount: 1_000_000,
  plantName: 'NMĐ Tân An',
  voltageKv: 110,
  deviceName: 'MBA T1',
  ...overrides,
});

const quote = (lines: TestinghubQuoteLine[], overrides: Partial<TestinghubQuote> = {}): TestinghubQuote => ({
  code: 'BG2600012',
  quoteName: 'Thí nghiệm định kỳ 2027',
  customerName: 'Công ty Điện lực A',
  customerAddress: 'Đà Nẵng',
  ownerName: 'Nguyễn Văn A',
  quoteDate: '2026-12-21',
  note: null,
  orderDiscountPercent: null,
  orderDiscountTotal: 0,
  lines,
  ...overrides,
});

describe('buildTestinghubVolume', () => {
  it('gộp dòng cùng nhà máy, cấp áp, thiết bị thành một thiết bị; mỗi dòng là một chỉ tiêu', () => {
    const payload = buildTestinghubVolume(
      quote([
        line(),
        line({ materialCode: 'MBA-02', quantity: 2, unitPrice: 500_000, plantName: ' nmđ  tân an ', deviceName: 'mba t1' }),
        line({ materialCode: 'MC-01', deviceName: 'MC 171', voltageKv: 110 }),
        line({ materialCode: 'MBA-01', voltageKv: 22 }),
      ]),
    );
    expect(payload).toMatchObject({
      external_ref: 'BG2600012',
      customer_name: 'Công ty Điện lực A',
      scope_name: 'Thí nghiệm định kỳ 2027',
      received_date: '2026-12-21',
      in_charge_name: 'Nguyễn Văn A',
      discount_percent: 0,
    });
    expect(payload?.devices).toEqual([
      {
        plant_name: 'NMĐ Tân An',
        voltage_kv: 110,
        device_name: 'MBA T1',
        quantity: 1,
        indicators: [
          { price_code: 'MBA-01', quantity: 1, unit_price: 1_000_000, price_note: null },
          { price_code: 'MBA-02', quantity: 2, unit_price: 500_000, price_note: null },
        ],
      },
      expect.objectContaining({ device_name: 'MC 171', indicators: [expect.objectContaining({ price_code: 'MC-01' })] }),
      expect.objectContaining({ device_name: 'MBA T1', voltage_kv: 22 }),
    ]);
  });

  it('dòng không gắn thiết bị (phí, công tác) không sang; không có dòng nào gắn thiết bị thì rỗng', () => {
    const payload = buildTestinghubVolume(quote([line(), line({ materialCode: 'CONG-TAC', plantName: null, deviceName: null })]));
    expect(payload?.devices).toHaveLength(1);
    expect(payload?.devices[0].indicators.map((indicator) => indicator.price_code)).toEqual(['MBA-01']);
    expect(buildTestinghubVolume(quote([line({ plantName: '  ', deviceName: 'MBA T1' }), line({ deviceName: null })]))).toBeNull();
  });

  it('không có tên báo giá thì phạm vi là "Báo giá <mã>"', () => {
    expect(buildTestinghubVolume(quote([line()], { quoteName: null }))?.scope_name).toBe('Báo giá BG2600012');
  });

  it('thiết bị quá 200 dòng: lỗi ghi lên báo giá, không gửi', () => {
    const many = Array.from({ length: 201 }, (_, index) => line({ materialCode: `MA-${index}` }));
    expect(() => buildTestinghubVolume(quote(many))).toThrow(TestinghubPayloadError);
  });
});

describe('orderDiscountPercent', () => {
  it('lấy phần trăm nhập; nhập số tiền thì chia cho thành tiền các dòng', () => {
    expect(orderDiscountPercent({ orderDiscountPercent: 5, orderDiscountTotal: 100_000, lines: [line()] })).toBe(5);
    expect(
      orderDiscountPercent({ orderDiscountPercent: null, orderDiscountTotal: 150_000, lines: [line(), line({ lineAmount: 2_000_000 })] }),
    ).toBe(5);
    expect(orderDiscountPercent({ orderDiscountPercent: null, orderDiscountTotal: 0, lines: [line()] })).toBe(0);
    expect(orderDiscountPercent({ orderDiscountPercent: null, orderDiscountTotal: 5_000_000, lines: [line()] })).toBe(100);
  });
});

describe('testinghubRejectionText', () => {
  it('đổi mã lỗi Testinghub thành câu tiếng Việt kèm chi tiết', () => {
    expect(testinghubRejectionText('ERR_VOLUME::INVALID_PRICE_CODE [KHONG-CO, MA-2]')).toBe(
      'Mã dịch vụ chưa có trong bảng mã giá Testinghub: KHONG-CO, MA-2',
    );
    expect(testinghubRejectionText('ERR_VOLUME::INVALID_DEVICE_TYPE [NM › MBA T1]')).toBe(
      'Không xác định được loại thiết bị từ các mã dịch vụ của thiết bị: NM › MBA T1',
    );
    expect(testinghubRejectionText(['devices.0.plant_name should not be empty'])).toBe(
      'Testinghub từ chối phiếu: devices.0.plant_name should not be empty.',
    );
    expect(testinghubRejectionText(undefined)).toBe('Testinghub từ chối phiếu: không rõ lý do.');
  });
});
