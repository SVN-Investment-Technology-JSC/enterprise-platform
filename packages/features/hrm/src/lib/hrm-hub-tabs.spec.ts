import { hubRedirectPath } from './hrm-hub-tabs';

describe('hubRedirectPath', () => {
  it('giữ tham số của liên kết cũ khi chuyển sang tab của trang gộp', () => {
    expect(hubRedirectPath('/profile?view=payslips', { selected: 'payslip-a' })).toBe('/profile?view=payslips&selected=payslip-a');
  });

  it('tham số của đích được ưu tiên, giá trị lặp và giá trị trống vẫn đúng', () => {
    expect(hubRedirectPath('/profile?view=payslips', { view: 'profile', tag: ['a', 'b'], empty: undefined })).toBe(
      '/profile?view=payslips&tag=a&tag=b',
    );
  });

  it('không có tham số thì giữ nguyên đích', () => {
    expect(hubRedirectPath('/profile?view=payslips', {})).toBe('/profile?view=payslips');
    expect(hubRedirectPath('/my-work', {})).toBe('/my-work');
  });

  it('mã hoá giá trị có ký tự đặc biệt', () => {
    expect(hubRedirectPath('/profile?view=payslips', { selected: 'a&b c' })).toBe('/profile?view=payslips&selected=a%26b+c');
  });
});
