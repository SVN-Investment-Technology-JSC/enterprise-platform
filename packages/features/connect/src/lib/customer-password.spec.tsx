/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { passwordBody, PasswordCard, passwordFormProblem } from './customer-password';

const mockApi = { passwordStatus: jest.fn(), setPassword: jest.fn() };
jest.mock('./connect-api', () => ({
  get customerApi() {
    return mockApi;
  },
}));

const fresh = { hasPassword: false, loginPhone: null, suggestedPhone: '0901234567', canResetWithoutCurrent: false };
const set = { hasPassword: true, loginPhone: '+84901234567', suggestedPhone: null, canResetWithoutCurrent: false };
const form = (over: Record<string, string> = {}) => ({ phone: '0901234567', newPassword: 'matkhau-moi', confirm: 'matkhau-moi', currentPassword: '', ...over });

describe('Mật khẩu đăng nhập của khách', () => {
  beforeEach(() => jest.clearAllMocks());

  it('kiểm biểu mẫu: số điện thoại, độ dài 8–128, nhập lại khớp, mật khẩu hiện tại khi cần', () => {
    expect(passwordFormProblem(form(), fresh)).toBeNull();
    expect(passwordFormProblem(form({ phone: '' }), fresh)).toBe('Nhập số điện thoại dùng để đăng nhập.');
    expect(passwordFormProblem(form({ phone: 'abc' }), fresh)).toBe('Số điện thoại chưa đúng.');
    expect(passwordFormProblem(form({ newPassword: 'ngan', confirm: 'ngan' }), fresh)).toBe('Mật khẩu cần từ 8 đến 128 ký tự.');
    expect(passwordFormProblem(form({ newPassword: 'x'.repeat(129), confirm: 'x'.repeat(129) }), fresh)).toBe('Mật khẩu cần từ 8 đến 128 ký tự.');
    expect(passwordFormProblem(form({ confirm: 'khac-nhau' }), fresh)).toBe('Hai lần nhập mật khẩu chưa khớp.');
    expect(passwordFormProblem(form(), set)).toBe('Nhập mật khẩu hiện tại.');
    expect(passwordFormProblem(form({ phone: '' }), { ...set, canResetWithoutCurrent: true })).toBeNull();
  });

  it('thân yêu cầu: gửi số khi chưa có hoặc đổi số; "0901…" và "+84901…" là một số; mật khẩu cũ chỉ khi cần', () => {
    expect(passwordBody(form(), fresh)).toEqual({ newPassword: 'matkhau-moi', phone: '0901234567' });
    expect(passwordBody(form(), { ...set, canResetWithoutCurrent: true })).toEqual({ newPassword: 'matkhau-moi' });
    expect(passwordBody(form({ phone: '0912 000 111' }), { ...set, canResetWithoutCurrent: true })).toEqual({ newPassword: 'matkhau-moi', phone: '0912 000 111' });
    expect(passwordBody(form({ currentPassword: 'cu-12345' }), set)).toEqual({ newPassword: 'matkhau-moi', currentPassword: 'cu-12345' });
  });

  it('thẻ: chưa đặt thì điền sẵn số gợi ý, báo lỗi trước khi gửi, lưu xong báo cách đăng nhập', async () => {
    mockApi.passwordStatus.mockResolvedValue(fresh);
    mockApi.setPassword.mockResolvedValue({ ...set });
    const onSaved = jest.fn();
    render(<PasswordCard onSaved={onSaved} />);
    expect(await screen.findByText(/Chưa đặt mật khẩu/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đặt mật khẩu' }));
    expect((screen.getByLabelText('Số điện thoại đăng nhập') as HTMLInputElement).value).toBe('0901234567');
    expect(screen.queryByLabelText('Mật khẩu hiện tại')).toBeNull();
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'matkhau-moi' } });
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu mới'), { target: { value: 'matkhau-khac' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu mật khẩu' }));
    expect(screen.getByRole('alert').textContent).toBe('Hai lần nhập mật khẩu chưa khớp.');
    expect(mockApi.setPassword).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu mới'), { target: { value: 'matkhau-moi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu mật khẩu' }));
    await waitFor(() => expect(mockApi.setPassword).toHaveBeenCalledWith({ newPassword: 'matkhau-moi', phone: '0901234567' }));
    expect(await screen.findByText(/Đã lưu mật khẩu\. Lần sau vào ô đăng nhập của SVN ERP/)).toBeTruthy();
    expect(screen.getByText('Đã đặt mật khẩu cho số +84901234567.')).toBeTruthy();
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ hasPassword: true }));
  });

  it('thẻ: đã có mật khẩu (phiên thường) thì phải nhập mật khẩu hiện tại; lỗi máy chủ hiện trong thẻ', async () => {
    mockApi.passwordStatus.mockResolvedValue(set);
    mockApi.setPassword.mockRejectedValue(new Error('Mật khẩu hiện tại không đúng.'));
    render(<PasswordCard startOpen />);
    fireEvent.change(await screen.findByLabelText('Mật khẩu hiện tại'), { target: { value: 'cu-12345' } });
    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'matkhau-moi' } });
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu mới'), { target: { value: 'matkhau-moi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu mật khẩu' }));
    await waitFor(() => expect(mockApi.setPassword).toHaveBeenCalledWith({ newPassword: 'matkhau-moi', currentPassword: 'cu-12345' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Mật khẩu hiện tại không đúng.');
  });
});
