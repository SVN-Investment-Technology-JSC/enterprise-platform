import { dispatchRequest } from './dispatch-dialog';

const base = {
  vehicleId: 'v1',
  driverId: '',
  startDate: '2026-12-07',
  startTime: '08:00',
  endDate: '2026-12-07',
  endTime: '17:00',
  destination: ' Tây Ninh ',
  purpose: '',
  passengers: '3',
  requesterUserId: '',
  note: '',
};

describe('dispatchRequest', () => {
  it('ghép request: bỏ khoảng trắng, rỗng thành null, số người thành số', () => {
    const built = dispatchRequest(base);
    expect('request' in built && built.request).toMatchObject({ vehicleId: 'v1', driverId: null, destination: 'Tây Ninh', purpose: null, passengers: 3, requesterUserId: null });
    expect('request' in built && new Date(built.request.endAt).getTime() > new Date(built.request.startAt).getTime()).toBe(true);
  });

  it('báo lỗi tiếng Việt: thiếu xe, thiếu giờ, giờ về không sau giờ đi', () => {
    expect(dispatchRequest({ ...base, vehicleId: '' })).toEqual({ error: 'Chọn xe.' });
    expect(dispatchRequest({ ...base, startTime: '' })).toEqual({ error: 'Chọn ngày và giờ đi.' });
    expect(dispatchRequest({ ...base, endTime: '' })).toEqual({ error: 'Chọn ngày và giờ về.' });
    expect(dispatchRequest({ ...base, endTime: '08:00' })).toEqual({ error: 'Giờ về phải sau giờ đi.' });
    expect(dispatchRequest({ ...base, endDate: '2026-12-06' })).toEqual({ error: 'Giờ về phải sau giờ đi.' });
  });

  it('không nhập số người thì null; có tài xế thì gửi id', () => {
    const built = dispatchRequest({ ...base, passengers: '', driverId: 'd1' });
    expect('request' in built && built.request).toMatchObject({ passengers: null, driverId: 'd1' });
  });
});
