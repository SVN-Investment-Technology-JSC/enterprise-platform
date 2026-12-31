/** @jest-environment jsdom */
import type { ChatPollView } from '@enterprise-platform/contracts-chat';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { chatApi } from './chat-api';
import { PollsDialog } from './group-board';

jest.mock('./chat-api', () => ({ chatApi: { createPoll: jest.fn(), votePoll: jest.fn(), addPollOption: jest.fn(), closePoll: jest.fn(), deletePoll: jest.fn() } }));
const api = chatApi as jest.Mocked<typeof chatApi>;
const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const nameOf = (id: string) => (id === ME ? 'Bạn' : 'An');

function poll(over: Partial<ChatPollView> = {}): ChatPollView {
  return {
    id: 'p1',
    question: 'Ăn gì trưa nay?',
    multiple: false,
    allowAddOptions: false,
    anonymous: false,
    endsAt: null,
    closed: false,
    createdBy: AN,
    createdAt: new Date().toISOString(),
    voterCount: 3,
    options: [
      { id: 'o1', label: 'Phở', voteCount: 2, voterIds: [ME, AN], voted: true },
      { id: 'o2', label: 'Bún', voteCount: 1, voterIds: ['x'], voted: false },
    ],
    ...over,
  };
}

describe('Bình chọn nhóm', () => {
  it('bỏ phiếu: chọn lựa chọn khác thay phiếu cũ (một lựa chọn); bấm lại lựa chọn đang chọn là bỏ phiếu', async () => {
    api.votePoll.mockResolvedValue(poll());
    const onChange = jest.fn();
    render(<PollsDialog conversationId="c1" polls={[poll()]} canCreate isAdmin={false} me={ME} nameOf={nameOf} onChange={onChange} onClose={jest.fn()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Bún/ }));
    });
    expect(api.votePoll).toHaveBeenLastCalledWith('c1', 'p1', ['o2']);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Phở/ }));
    });
    expect(api.votePoll).toHaveBeenLastCalledWith('c1', 'p1', []);
    expect(onChange).toHaveBeenCalled();
  });

  it('chọn nhiều: thêm/bớt trong danh sách phiếu của mình; bình chọn đã khoá không bỏ phiếu được', async () => {
    api.votePoll.mockResolvedValue(poll());
    const multi = poll({ multiple: true });
    const { rerender } = render(<PollsDialog conversationId="c1" polls={[multi]} canCreate isAdmin={false} me={ME} nameOf={nameOf} onChange={jest.fn()} onClose={jest.fn()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Bún/ }));
    });
    expect(api.votePoll).toHaveBeenLastCalledWith('c1', 'p1', ['o1', 'o2']);
    rerender(<PollsDialog conversationId="c1" polls={[poll({ closed: true })]} canCreate isAdmin={false} me={ME} nameOf={nameOf} onChange={jest.fn()} onClose={jest.fn()} />);
    expect((screen.getByRole('button', { name: /Bún/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Đã khoá/)).toBeTruthy();
  });

  it('chỉ người tạo / trưởng-phó nhóm thấy nút khoá và xoá; người khác thì không', () => {
    const { rerender } = render(<PollsDialog conversationId="c1" polls={[poll()]} canCreate isAdmin={false} me={ME} nameOf={nameOf} onChange={jest.fn()} onClose={jest.fn()} />);
    expect(screen.queryByRole('button', { name: /Khoá bình chọn/ })).toBeNull();
    rerender(<PollsDialog conversationId="c1" polls={[poll()]} canCreate isAdmin me={ME} nameOf={nameOf} onChange={jest.fn()} onClose={jest.fn()} />);
    expect(screen.getByRole('button', { name: /Khoá bình chọn/ })).toBeTruthy();
    rerender(<PollsDialog conversationId="c1" polls={[poll({ createdBy: ME })]} canCreate isAdmin={false} me={ME} nameOf={nameOf} onChange={jest.fn()} onClose={jest.fn()} />);
    expect(screen.getByRole('button', { name: /Khoá bình chọn/ })).toBeTruthy();
  });

  it('tạo bình chọn: cần chủ đề và ít nhất 2 lựa chọn khác nhau; gửi đúng tuỳ chọn', async () => {
    const created = poll({ id: 'p2', question: 'Họp lúc mấy giờ?' });
    api.createPoll.mockResolvedValue(created);
    const onChange = jest.fn();
    render(<PollsDialog conversationId="c1" polls={[]} canCreate isAdmin={false} me={ME} nameOf={nameOf} onChange={onChange} onClose={jest.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tạo bình chọn' }));
    const form = await screen.findByRole('dialog', { name: 'Tạo bình chọn' });
    const submit = within(form).getByRole('button', { name: 'Tạo bình chọn' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText('Chủ đề bình chọn'), { target: { value: 'Họp lúc mấy giờ?' } });
    fireEvent.change(within(form).getByLabelText('Lựa chọn 1'), { target: { value: '9h' } });
    fireEvent.change(within(form).getByLabelText('Lựa chọn 2'), { target: { value: '9H' } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText('Lựa chọn 2'), { target: { value: '10h' } });
    fireEvent.click(within(form).getByLabelText('Chọn nhiều phương án'));
    fireEvent.click(within(form).getByLabelText('Ẩn người bình chọn'));
    expect(submit.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(api.createPoll).toHaveBeenCalledWith('c1', { question: 'Họp lúc mấy giờ?', options: ['9h', '10h'], multiple: true, allowAddOptions: false, anonymous: true, endsAt: null });
    expect(onChange).toHaveBeenCalledWith([created]);
  });

  it('không có quyền tạo thì không thấy nút Tạo bình chọn', () => {
    render(<PollsDialog conversationId="c1" polls={[]} canCreate={false} isAdmin={false} me={ME} nameOf={nameOf} onChange={jest.fn()} onClose={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Tạo bình chọn' })).toBeNull();
  });
});

describe('Bảng tin nhóm với API của nơi khác (nhóm khách ERP Connect)', () => {
  it('bỏ phiếu đi qua `api` truyền vào, không gọi API chat nội bộ; không có `deletePoll` thì không có nút Xoá', async () => {
    const votePoll = jest.fn(async () => poll());
    const board = { createNote: jest.fn(), updateNote: jest.fn(), deleteNote: jest.fn(), createPoll: jest.fn(), votePoll, addPollOption: jest.fn(), closePoll: jest.fn() };
    render(<PollsDialog conversationId="c9" polls={[poll({ createdBy: ME })]} canCreate isAdmin me={ME} nameOf={nameOf} onChange={jest.fn()} onClose={jest.fn()} api={board} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Bún/ }));
    });
    expect(votePoll).toHaveBeenCalledWith('c9', 'p1', ['o2']);
    expect(api.votePoll).not.toHaveBeenCalledWith('c9', expect.anything(), expect.anything());
    expect(screen.queryByRole('button', { name: /Xoá/ })).toBeNull();
  });
});
