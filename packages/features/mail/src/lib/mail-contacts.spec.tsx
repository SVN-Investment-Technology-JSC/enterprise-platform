/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MailContactsDialog } from './mail-contacts';

const contact = { id: 'c1', name: 'Trần Bình', emails: ['binh@khach.vn'], phones: ['0901'], company: 'Khách A', title: 'Giám đốc', note: '' };
const mockApi = {
  contacts: jest.fn(async () => [contact]),
  saveContact: jest.fn(async (input: unknown) => input),
  deleteContact: jest.fn(async () => undefined),
  importContacts: jest.fn(async () => ({ created: 2, updated: 0, skipped: 0 })),
  groups: jest.fn(async () => []),
};
jest.mock('./mail-api', () => ({ mailApi: new Proxy({}, { get: (_t, key: string) => (mockApi as Record<string, unknown>)[key] }), MAIL_BASE: '/x' }));

beforeEach(() => jest.clearAllMocks());

describe('Danh bạ', () => {
  it('liệt kê, tìm kiếm gọi API với từ khoá, mở thẻ và Soạn thư / Thư gần đây', async () => {
    const onCompose = jest.fn();
    const onRecent = jest.fn();
    render(<MailContactsDialog onClose={() => undefined} onCompose={onCompose} onRecent={onRecent} />);
    fireEvent.click(await screen.findByText('Trần Bình'));
    expect((screen.getByLabelText('Công ty') as HTMLInputElement).value).toBe('Khách A');
    fireEvent.click(screen.getByRole('button', { name: /Soạn thư/ }));
    expect(onCompose).toHaveBeenCalledWith(['binh@khach.vn']);
    fireEvent.click(screen.getByText('Trần Bình'));
    fireEvent.click(screen.getByRole('button', { name: 'Thư gần đây' }));
    expect(onRecent).toHaveBeenCalledWith('binh@khach.vn');
    fireEvent.change(screen.getByLabelText('Tìm liên hệ'), { target: { value: 'khach' } });
    await waitFor(() => expect(mockApi.contacts).toHaveBeenCalledWith('khach'));
  });

  it('thêm liên hệ mới: nhiều email/điện thoại, địa chỉ sai bị chặn ở trình duyệt', async () => {
    render(<MailContactsDialog onClose={() => undefined} onCompose={() => undefined} onRecent={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Liên hệ mới' }));
    fireEvent.change(screen.getByLabelText('Tên'), { target: { value: 'Lê Hà' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ha@x.vn\nsai' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Địa chỉ không hợp lệ: sai');
    expect(mockApi.saveContact).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ha@x.vn\nha2@x.vn' } });
    fireEvent.change(screen.getByLabelText('Điện thoại'), { target: { value: '0911\n0922' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mockApi.saveContact).toHaveBeenCalledWith(expect.objectContaining({ name: 'Lê Hà', emails: ['ha@x.vn', 'ha2@x.vn'], phones: ['0911', '0922'] })));
  });

  it('nhập tệp CSV gửi danh sách liên hệ đã đọc lên máy chủ', async () => {
    render(<MailContactsDialog onClose={() => undefined} onCompose={() => undefined} onRecent={() => undefined} />);
    await screen.findByText('Trần Bình');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['Tên,Email\nA,a@x.vn\nB,b@x.vn\n'], 'ds.csv', { type: 'text/csv' });
    Object.defineProperty(file, 'text', { value: async () => 'Tên,Email\nA,a@x.vn\nB,b@x.vn\n' });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(mockApi.importContacts).toHaveBeenCalled());
    expect((mockApi.importContacts.mock.calls[0] as unknown as [{ name: string }[]])[0].map((item) => item.name)).toEqual(['A', 'B']);
    expect(within(document.body).queryByText(/Không thấy liên hệ/)).toBeNull();
  });
});
