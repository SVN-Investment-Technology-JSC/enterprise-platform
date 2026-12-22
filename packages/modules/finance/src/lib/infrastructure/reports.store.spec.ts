import { reportAccountFilter } from './reports.store.js';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'BBBBBBBB-0000-4000-8000-000000000002';

describe('lọc tài khoản của báo cáo thu chi', () => {
  it('bỏ trống: mọi tài khoản', () => {
    expect(reportAccountFilter({})).toBeNull();
    expect(reportAccountFilter({ accountIds: [] })).toBeNull();
  });

  it('một tài khoản kiểu cũ (accountId) vẫn chạy', () => {
    expect(reportAccountFilter({ accountId: A })).toEqual([A]);
  });

  it('danh sách tài khoản thay cho accountId, bỏ trùng, chữ thường', () => {
    expect(reportAccountFilter({ accountId: A, accountIds: [B, B.toLowerCase(), ` ${A} `] })).toEqual([B.toLowerCase(), A]);
  });

  it('mã sai định dạng báo lỗi dữ liệu, không để lỗi SQL', () => {
    expect(() => reportAccountFilter({ accountIds: [A, 'abc'] })).toThrow('Tài khoản lọc không hợp lệ.');
  });
});
