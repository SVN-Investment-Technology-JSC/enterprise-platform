import type { QuoteVolumeReading } from '@enterprise-platform/contracts-crm';
import {
  EMPTY_VOLUME,
  VOLUME_DEVICES_MAX,
  appendReading,
  buildTestinghubProposal,
  parseVoltage,
  readingInput,
  volumeCounts,
  type VolumeDevice,
} from './quote-volume.js';
import type { TestinghubQuoteLine } from './testinghub-volume.js';

type Entry = NonNullable<QuoteVolumeReading['sections'][string]>[number];
const device = (name: string, fields: Record<string, string> = {}, found?: boolean): Entry => ({ kind: 'device', fields: { name, ...fields }, ...(found === undefined ? {} : { found }) });
const plant = (name: string, ...children: Entry[]): Entry => ({ kind: 'plant', fields: { name }, children });
const part = (devices: Entry[], fields: Record<string, string> = {}) => ({ fields, sections: { devices } });
const stored = (name: string, extra: Partial<VolumeDevice> = {}): VolumeDevice => ({ name, sign: null, voltageKv: null, quantity: 1, deviceType: null, tests: [], ...extra });
const line = (deviceName: string | null, extra: Partial<TestinghubQuoteLine> = {}): TestinghubQuoteLine => ({
  materialCode: 'M',
  materialName: 'Thí nghiệm định kỳ',
  unit: 'Lần',
  quantity: 1,
  plantName: null,
  voltageKv: null,
  deviceName,
  ...extra,
});

describe('parseVoltage', () => {
  it.each([
    ['22kV', 22],
    ['0,4 kV', 0.4],
    ['400V', 0.4],
    ['110/22kV', 110],
    ['10.5', 10.5],
    ['', null],
    ['không rõ', null],
    ['0kV', null],
    ['99999kV', null],
  ])('%s', (text, expected) => expect(parseVoltage(text)).toBe(expected));
});

describe('appendReading', () => {
  it('đổi chữ Trợ lý ghi thành thiết bị', () => {
    const state = appendReading(EMPTY_VOLUME, part([plant('TBA  Phú Sơn', device('Máy cắt 22kV', { sign: '471; 473,471', voltage: '22kV', quantity: '2 bộ', deviceType: 'Máy cắt', tests: '50/51; 67N ;; 50/51' }, true))], { projectName: 'Phú Sơn' }));
    expect(state).toEqual({
      projectName: 'Phú Sơn',
      currentPlant: 'TBA Phú Sơn',
      plants: [{ name: 'TBA Phú Sơn', devices: [{ name: 'Máy cắt 22kV', sign: '471, 473', voltageKv: 22, quantity: 2, deviceType: 'Máy cắt', tests: ['50/51', '67N'] }] }],
    });
  });

  it('phần sau nối vào nhà máy đang đọc dở, nhà máy trùng tên thì gộp, tên dự án giữ của phần đầu', () => {
    const first = appendReading(EMPTY_VOLUME, part([plant('NMĐG Hòa Bình 1', device('MBA T1')), plant('TBA Vĩnh Hậu', device('MC 171'))], { projectName: 'A' }));
    const next = appendReading(first, part([device('MC 172'), plant('nmđg hòa bình 1', device('MBA T2'))], { projectName: 'B' }));
    expect(next.projectName).toBe('A');
    expect(next.plants.map((item) => [item.name, item.devices.map((d) => d.name)])).toEqual([
      ['NMĐG Hòa Bình 1', ['MBA T1', 'MBA T2']],
      ['TBA Vĩnh Hậu', ['MC 171', 'MC 172']],
    ]);
    // Bản đang lưu không bị sửa.
    expect(volumeCounts(first)).toEqual({ plantCount: 2, deviceCount: 2 });
  });

  it('bỏ thiết bị không có trong tài liệu, không tên; giữ khi đọc bằng ảnh', () => {
    const state = appendReading(EMPTY_VOLUME, part([device('Bịa', {}, false), device(' '), device('Từ ảnh'), device('Có thật', {}, true)]));
    expect(state.plants).toEqual([{ name: '', devices: [expect.objectContaining({ name: 'Từ ảnh', quantity: null }), expect.objectContaining({ name: 'Có thật' })] }]);
  });

  it('mã chức năng rơ le và mã định mức không phải ký hiệu', () => {
    const [relay, sync, feeder, ct, breaker] = appendReading(
      EMPTY_VOLUME,
      part([
        device('Rơ le bảo vệ quá dòng', { sign: '50/51, 67N, FR', tests: '50/51; 67N' }),
        device('Rơ le kiểm tra đồng bộ', { sign: '25' }),
        device('Thí nghiệm relay F67', { sign: '131, 132, 87T' }),
        device('Thí nghiệm TI', { sign: 'EA.42030' }),
        device('Máy cắt', { sign: '71, 72' }),
      ]),
    ).plants[0].devices;
    expect(relay).toMatchObject({ sign: null, tests: ['50/51', '67N', 'FR'] });
    expect(sync).toMatchObject({ sign: null, tests: ['25'] });
    expect(feeder).toMatchObject({ sign: '131, 132', tests: ['87T'] });
    expect(ct.sign).toBeNull();
    // Chỉ rơ le mới có mã chức năng: máy cắt 71, 72 là ký hiệu thật.
    expect(breaker.sign).toBe('71, 72');
  });

  it('tiêu đề nhóm không thành nhà máy', () => {
    const heading = (name: string, ...children: unknown[]) => ({ kind: 'plant', fields: { name }, children });
    const read = (...devices: unknown[]) =>
      appendReading(EMPTY_VOLUME, { fields: {}, sections: { devices } } as never).plants.map((plant) => [plant.name, plant.devices.length]);
    expect(
      read(
        heading('PHẦN THIẾT BỊ ĐIỆN NHẤT THỨ', device('Máy cắt')),
        heading('II. Thí nghiệm thiết bị nhị thứ phía 110kV', device('Rơ le')),
        heading('Ngăn 271', device('Dao cách ly')),
      ),
    ).toEqual([['', 3]]);
    expect(read(heading('NMĐ Đăk Hòa', device('Máy cắt')), heading('Thiết bị nhị thứ', device('Rơ le')))).toEqual([['NMĐ Đăk Hòa', 2]]);
    for (const name of ['TBA 110kV Vĩnh Hậu', 'Trạm cắt', 'Phía nhà máy', 'Thí nghiệm nhị thứ TBA 110kV', 'Ngân Sơn'])
      expect(read(heading(name, device('Máy cắt')))).toEqual([[name, 1]]);
  });

  it('dữ liệu hỏng từ trình duyệt không làm lỗi, số thiết bị có trần', () => {
    expect(appendReading(EMPTY_VOLUME, { fields: null, sections: { devices: [null, 3, { kind: 'plant' }] } } as never)).toEqual(EMPTY_VOLUME);
    expect(appendReading(EMPTY_VOLUME, { fields: {}, sections: {} } as never)).toEqual(EMPTY_VOLUME);
    const many = Array.from({ length: 700 }, (_, index) => device(`T${index}`));
    expect(volumeCounts(appendReading(appendReading(EMPTY_VOLUME, part(many)), part(many))).deviceCount).toBe(VOLUME_DEVICES_MAX);
    expect(appendReading(EMPTY_VOLUME, part([device('x'.repeat(900), { quantity: '1.200', voltage: '1' })])).plants[0].devices[0]).toMatchObject({ name: 'x'.repeat(500), quantity: 1200 });
  });

  it('lượt đọc sau gửi kèm nhà máy đã gặp', () => {
    expect(readingInput(EMPTY_VOLUME, 1, ['Máy cắt'])).toEqual({ part: 1, params: { deviceTypes: ['Máy cắt'] } });
    const state = appendReading(EMPTY_VOLUME, part([plant('A', device('x')), plant('B', device('y'))]));
    expect(readingInput(state, 2, [])).toEqual({ part: 2, params: { deviceTypes: [], previousPlants: ['A', 'B'], currentPlant: 'B' } });
  });
});

describe('buildTestinghubProposal', () => {
  const file = (plants: { name: string; devices: VolumeDevice[] }[], projectName: string | null = null, fileName = 'KL.xlsx') => ({ fileName, projectName, plants });

  it('không có thiết bị nào thì rỗng', () => {
    expect(buildTestinghubProposal({ lines: [line(null)], files: [file([{ name: 'A', devices: [] }])], scopeName: 'S' })).toBeNull();
  });

  it('chỉ có cột Thiết bị: mỗi thiết bị một dòng, dịch vụ thành phép thử', () => {
    const lines = [
      line('MBA T1', { plantName: 'NM A', voltageKv: 110, quantity: 1, materialName: 'Đo điện trở cách điện' }),
      line('MBA  t1', { plantName: 'nm a', voltageKv: 110, quantity: 2, materialName: 'Đo tỷ số biến' }),
      line(null, { materialName: 'Phí công tác' }),
    ];
    expect(buildTestinghubProposal({ lines, files: [], scopeName: 'S' })).toEqual({
      files: [],
      plants: [{ name: 'NM A', devices: [{ name: 'MBA T1', sign: null, voltage_kv: 110, quantity: 2, device_type: null, tests: ['Đo điện trở cách điện', 'Đo tỷ số biến'], note: null }] }],
    });
  });

  it('trùng thiết bị thì theo báo giá và ghi chú chỗ tệp ghi khác; loại và phép thử lấy từ tệp', () => {
    const files = [file([{ name: 'NM A', devices: [stored('Máy biến áp', { sign: 'T1', voltageKv: 115, quantity: 1, deviceType: 'Máy biến áp', tests: ['Đo tgδ'] }), stored('Máy cắt', { sign: '171' })] }])];
    const proposal = buildTestinghubProposal({ lines: [line('T1', { plantName: 'NM A', voltageKv: 110, quantity: 2 })], files, scopeName: 'S' });
    expect(proposal?.files).toEqual(['KL.xlsx']);
    expect(proposal?.plants).toHaveLength(1);
    expect(proposal?.plants[0].devices).toEqual([
      { name: 'Máy biến áp', sign: 'T1', voltage_kv: 110, quantity: 2, device_type: 'Máy biến áp', tests: ['Đo tgδ'], note: 'Tệp ghi số lượng 1; Tệp ghi 115 kV' },
      expect.objectContaining({ name: 'Máy cắt', note: null }),
    ]);
  });

  it('khác nhà máy thì không gộp; báo giá không ghi nhà máy thì tìm ở mọi nhà máy', () => {
    const files = [file([{ name: 'NM A', devices: [stored('MBA T1')] }, { name: 'NM B', devices: [stored('MC 171')] }])];
    const other = buildTestinghubProposal({ lines: [line('MBA T1', { plantName: 'NM B' })], files, scopeName: 'S' });
    expect(other?.plants.map((item) => item.devices.length)).toEqual([1, 2]);
    const any = buildTestinghubProposal({ lines: [line('MC 171', { quantity: 3 })], files, scopeName: 'S' });
    expect(any?.plants[1].devices).toEqual([expect.objectContaining({ quantity: 3, note: 'Tệp ghi số lượng 1' })]);
  });

  it('hai thiết bị trùng tên trong báo giá không cùng nhận một thiết bị của tệp', () => {
    const files = [file([{ name: 'A', devices: [stored('MC')] }])];
    const proposal = buildTestinghubProposal({ lines: [line('MC', { voltageKv: 22 }), line('MC', { voltageKv: 110 })], files, scopeName: 'S' });
    expect(proposal?.plants[0].devices.map((d) => d.voltage_kv)).toEqual([22, 110]);
  });

  it('tệp không ghi nhà máy: lấy nhà máy duy nhất của báo giá, rồi tên dự án, rồi tên báo giá', () => {
    const files = (projectName: string | null) => [file([{ name: '', devices: [stored('MC')] }], projectName)];
    const nameOf = (lines: TestinghubQuoteLine[], projectName: string | null) => buildTestinghubProposal({ lines, files: files(projectName), scopeName: 'Báo giá X' })?.plants[0].name;
    expect(nameOf([line('MBA', { plantName: 'NM A' })], 'Dự án P')).toBe('NM A');
    expect(nameOf([], 'Dự án P')).toBe('Dự án P');
    expect(nameOf([], null)).toBe('Báo giá X');
  });

  it('nhiều tệp ghép theo nhà máy, số thiết bị gửi có trần', () => {
    const many = Array.from({ length: 800 }, (_, index) => stored(`T${index}`));
    const proposal = buildTestinghubProposal({ lines: [], files: [file([{ name: 'A', devices: many }]), file([{ name: 'a', devices: many }], null, '2.pdf')], scopeName: 'S' });
    expect(proposal?.files).toEqual(['KL.xlsx', '2.pdf']);
    expect(proposal?.plants.map((item) => item.devices.length)).toEqual([VOLUME_DEVICES_MAX]);
  });
});
