/** @jest-environment jsdom */
import { DEFAULT_PREFS, loadPrefs, parsePrefs, PREFS_KEY, savePrefs } from './calendar-prefs';

describe('lựa chọn xem lịch ghi nhớ', () => {
  afterEach(() => window.localStorage.clear());

  it('dữ liệu hỏng hoặc sai kiểu thì dùng mặc định', () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs({ view: 'năm', tab: 'rooms', sources: ['RÁC'], userIds: [1, 'u-an'] })).toMatchObject({ view: 'month', tab: 'rooms', sources: DEFAULT_PREFS.sources, userIds: ['u-an'] });
  });

  it('lưu rồi đọc lại', () => {
    savePrefs({ ...DEFAULT_PREFS, view: 'week', userIds: ['u-an'], typeIds: ['t-meet'], sources: ['EVENT', 'LEAVE'] });
    expect(loadPrefs()).toMatchObject({ view: 'week', userIds: ['u-an'], typeIds: ['t-meet'], sources: ['EVENT', 'LEAVE'] });
  });

  it('JSON hỏng trong localStorage thì không văng lỗi', () => {
    window.localStorage.setItem(PREFS_KEY, '{không phải json');
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
  });

  it('trình duyệt chặn localStorage thì không văng lỗi', () => {
    const spy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => savePrefs(DEFAULT_PREFS)).not.toThrow();
    spy.mockRestore();
    const get = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(loadPrefs()).toEqual(DEFAULT_PREFS);
    get.mockRestore();
  });
});

describe('nguồn Điều xe', () => {
  it('lựa chọn lưu từ bản cũ (không có v) được thêm nguồn Điều xe; bản mới giữ đúng lựa chọn của người dùng', () => {
    expect(parsePrefs({ sources: ['EVENT', 'LEAVE'] }).sources).toEqual(['EVENT', 'LEAVE', 'DISPATCH']);
    expect(parsePrefs({ v: 2, sources: ['EVENT', 'LEAVE'] }).sources).toEqual(['EVENT', 'LEAVE']);
    expect(parsePrefs({ v: 2, sources: ['EVENT', 'DISPATCH'] }).sources).toEqual(['EVENT', 'DISPATCH']);
    expect(DEFAULT_PREFS.sources).toContain('DISPATCH');
  });
});

describe('cột Chờ duyệt', () => {
  it('mặc định tắt; chỉ nhận lựa chọn đã lưu từ bản 3; bản trước (mặc định bật) ra tắt', () => {
    expect(DEFAULT_PREFS.showPending).toBe(false);
    expect(parsePrefs({}).showPending).toBe(false);
    expect(parsePrefs({ showPending: true }).showPending).toBe(false);
    expect(parsePrefs({ v: 2, showPending: true }).showPending).toBe(false);
    expect(parsePrefs({ v: 3, showPending: true }).showPending).toBe(true);
    expect(parsePrefs({ v: 3, showPending: 'x' }).showPending).toBe(false);
    savePrefs({ ...DEFAULT_PREFS, showPending: true });
    expect(loadPrefs().showPending).toBe(true);
    window.localStorage.clear();
  });
});

describe('Điều xe và Phòng họp mặc định xem theo tháng', () => {
  it('mặc định là tháng cho cả hai tab', () => {
    expect(DEFAULT_PREFS.fleetView).toBe('month');
    expect(DEFAULT_PREFS.roomsView).toBe('month');
    expect(DEFAULT_PREFS.driverIds).toEqual([]);
  });

  it('lựa chọn tuần lưu từ bản cũ (chưa có v hoặc v nhỏ hơn 4) bị bỏ: ai cũng thấy tháng', () => {
    expect(parsePrefs({ fleetView: 'week', roomsView: 'week' })).toMatchObject({ fleetView: 'month', roomsView: 'month' });
    expect(parsePrefs({ v: 2, fleetView: 'week' }).fleetView).toBe('month');
    expect(parsePrefs({ v: 3, fleetView: 'week', showPending: true })).toMatchObject({ fleetView: 'month', showPending: true });
  });

  it('từ v4, lựa chọn tuần và danh sách do người dùng tự chọn được nhớ; lưu rồi đọc lại', () => {
    expect(parsePrefs({ v: 4, fleetView: 'week', roomsView: 'week' })).toMatchObject({ fleetView: 'week', roomsView: 'week' });
    expect(parsePrefs({ v: 4, fleetView: 'list' }).fleetView).toBe('list');
    expect(parsePrefs({ v: 4, fleetView: 'năm', roomsView: 'list' })).toMatchObject({ fleetView: 'month', roomsView: 'month' });
    savePrefs({ ...DEFAULT_PREFS, fleetView: 'list', roomsView: 'week', driverIds: ['d1'] });
    expect(loadPrefs()).toMatchObject({ fleetView: 'list', roomsView: 'week', driverIds: ['d1'] });
    window.localStorage.clear();
  });

  it('nâng lên v4 không thêm lại nguồn Điều xe cho người đã tắt từ v2', () => {
    expect(parsePrefs({ v: 4, sources: ['EVENT', 'LEAVE'] }).sources).toEqual(['EVENT', 'LEAVE']);
  });
});
