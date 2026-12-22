import { deviceTextsOf, isDeviceTextsEmpty, parseDeviceTexts, sameDeviceTexts } from './quote-line-device.model';

describe('ô Thiết bị của dòng báo giá', () => {
  it('rỗng cả ba là dòng không gắn thiết bị', () => {
    expect(parseDeviceTexts({ plant: ' ', voltage: '', device: '' })).toEqual({ ok: true, value: { plantName: null, voltageKv: null, deviceName: null } });
    expect(isDeviceTextsEmpty({ plant: ' ', voltage: '', device: '' })).toBe(true);
  });

  it('đủ nhà máy và thiết bị; cấp áp tuỳ chọn, số kV không âm', () => {
    expect(parseDeviceTexts({ plant: ' NMĐ Tân An ', voltage: '22.5', device: 'MBA T1 ' })).toEqual({
      ok: true,
      value: { plantName: 'NMĐ Tân An', voltageKv: 22.5, deviceName: 'MBA T1' },
    });
    expect(parseDeviceTexts({ plant: 'NM', voltage: '', device: 'MC' })).toMatchObject({ ok: true, value: { voltageKv: null } });
    expect(parseDeviceTexts({ plant: 'NM', voltage: '-1', device: 'MC' })).toMatchObject({ ok: false });
    expect(parseDeviceTexts({ plant: 'NM', voltage: 'abc', device: 'MC' })).toMatchObject({ ok: false });
  });

  it('thiếu nhà máy hoặc thiết bị thì báo lỗi', () => {
    expect(parseDeviceTexts({ plant: 'NM', voltage: '', device: '' })).toMatchObject({ ok: false });
    expect(parseDeviceTexts({ plant: '', voltage: '110', device: '' })).toMatchObject({ ok: false });
  });

  it('giá trị ban đầu từ dòng đã lưu, so sánh để biết đã sửa', () => {
    const texts = deviceTextsOf({ plantName: 'NM', voltageKv: 110, deviceName: 'MBA' });
    expect(texts).toEqual({ plant: 'NM', voltage: '110', device: 'MBA' });
    expect(deviceTextsOf(undefined)).toEqual({ plant: '', voltage: '', device: '' });
    expect(sameDeviceTexts(texts, { ...texts })).toBe(true);
    expect(sameDeviceTexts(texts, { ...texts, device: 'MBA2' })).toBe(false);
  });
});
