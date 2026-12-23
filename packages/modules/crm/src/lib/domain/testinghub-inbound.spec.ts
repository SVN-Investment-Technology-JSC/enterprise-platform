import { inboundDetailHash, inboundServices, type TestinghubVolumeDetail, type TestinghubVolumeDevice } from './testinghub-inbound.js';

const device = (deviceType: string | null | undefined, ...indicators: [string | null, string][]): TestinghubVolumeDevice => ({
  plantName: 'NM',
  voltageKv: 110,
  deviceName: 'T1',
  deviceType,
  indicators: indicators.map(([priceCode, categoryName]) => ({ priceCode, categoryName, quantity: 1, unitPrice: 1 })),
});

const detail = (...devices: TestinghubVolumeDevice[]): TestinghubVolumeDetail => ({
  id: '12',
  rootId: null,
  versionNo: 1,
  status: 'draft',
  code: null,
  externalRef: null,
  customerName: 'A',
  customerAddress: null,
  scopeName: 'B',
  receivedDate: null,
  note: null,
  discountPercent: 0,
  createdByEmail: null,
  createdByName: null,
  devices,
});

describe('inboundServices', () => {
  it('tên là hạng mục kèm loại thiết bị, bỏ dấu (*); chỉ các mã được hỏi, mỗi mã một dịch vụ', () => {
    const volume = detail(
      device('Máy biến áp', ['test-01', 'Đo điện trở cách điện (*)'], ['TEST-02', 'Đo điện trở một chiều']),
      device('Cáp điện lực', ['TEST-01', 'Tên khác']),
    );
    expect(inboundServices(volume, ['TEST-01'])).toEqual([
      { code: 'TEST-01', name: 'Đo điện trở cách điện - Máy biến áp', unit: 'Cái', description: 'Từ Testinghub, phiếu khối lượng #12' },
    ]);
  });

  it('thiếu loại thiết bị hoặc tên hạng mục thì lấy phần còn lại, thiếu cả hai thì lấy mã; tên không quá 255 ký tự', () => {
    const volume = detail(device(undefined, ['A', 'Đo cách điện'], ['B', ''], ['C', 'x'.repeat(400)]));
    expect(inboundServices(volume, ['A', 'B', 'C']).map((service) => service.name)).toEqual(['Đo cách điện', 'B', 'x'.repeat(255)]);
  });

  it('loại thiết bị không làm đổi mã băm nội dung, nên phiếu đã đồng bộ không bị ghi lại', () => {
    expect(inboundDetailHash(detail(device('Máy biến áp', ['A', 'Đo'])))).toBe(inboundDetailHash(detail(device(undefined, ['A', 'Đo']))));
  });
});
