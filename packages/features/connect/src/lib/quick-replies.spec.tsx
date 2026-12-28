/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useRef } from 'react';
import { ComposerTriggerZone, findComposerTrigger, registerConnectComposerTrigger } from './composer-trigger';
import { QuickRepliesManager, quickReplyTrigger, resetQuickReplyCache } from './quick-replies';

const mockStaffApi = {
  quickReplies: jest.fn(),
  createQuickReply: jest.fn(() => Promise.resolve({})),
  updateQuickReply: jest.fn(() => Promise.resolve({})),
  deleteQuickReply: jest.fn(() => Promise.resolve()),
};
jest.mock('./message-actions-api', () => ({
  get staffMessageApi() {
    return mockStaffApi;
  },
  messageActionsApi: () => ({}),
}));
jest.mock('./connect-api', () => ({ connectJson: jest.fn(() => Promise.resolve({ tenantName: 'Minh Phát' })) }));

const LIST = {
  canManageShared: false,
  items: [
    { id: 'q1', scope: 'personal', title: 'Chào khách', body: 'Chào {ten_khach}, em là {ten_nhan_vien} bên {ten_cong_ty}.', shortcut: 'chao', updatedAt: '', canEdit: true },
    { id: 'q2', scope: 'shared', title: 'Báo giá', body: 'Em gửi báo giá ạ.', shortcut: 'baogia', updatedAt: '', canEdit: false },
  ],
};

describe('ký tự gợi mở ở ô soạn ("/" mẫu trả lời, "#" gắn đơn)', () => {
  it('chỉ mở khi đứng đầu ô hoặc sau khoảng trắng, chưa có khoảng trắng tới con trỏ', () => {
    expect(findComposerTrigger('/ch', 3, ['/'])).toEqual({ char: '/', query: 'ch', start: 0, end: 3 });
    expect(findComposerTrigger('Dạ anh /bao', 11, ['/', '#'])).toEqual({ char: '/', query: 'bao', start: 7, end: 11 });
    expect(findComposerTrigger('xem #SO-10', 10, ['/', '#'])).toMatchObject({ char: '#', query: 'SO-10' });
    expect(findComposerTrigger('https://a.vn/x', 14, ['/'])).toBeNull();
    expect(findComposerTrigger('/chao anh', 9, ['/'])).toBeNull();
    expect(findComposerTrigger('a/b', 3, ['/'])).toBeNull();
    expect(findComposerTrigger('/x', 2, [])).toBeNull();
    expect(findComposerTrigger(`/${'a'.repeat(40)}`, 41, ['/'])).toBeNull();
  });
});

/** Ô soạn giả: textarea thật (sự kiện gõ nổi bọt lên vỏ) + `replaceText` như `ComposerHandle`. */
function Harness({ replaceText, triggers }: { replaceText: jest.Mock; triggers: Parameters<typeof ComposerTriggerZone>[0]['triggers'] }) {
  const composer = useRef({ focus: jest.fn(), addFiles: jest.fn(), addDocument: jest.fn(), replaceText });
  return (
    <ComposerTriggerZone side="staff" composer={composer} triggers={triggers}>
      <textarea aria-label="Nhập tin nhắn" />
    </ComposerTriggerZone>
  );
}

const type = (box: HTMLTextAreaElement, value: string) => {
  box.value = value;
  box.setSelectionRange(value.length, value.length);
  fireEvent.input(box, { target: { value } });
};

describe('bảng chọn mẫu trả lời nhanh khi gõ "/" (mẫu màn 7)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetQuickReplyCache();
    mockStaffApi.quickReplies.mockResolvedValue(LIST);
  });

  it('gõ "/" hiện mẫu, lọc theo chữ sau "/", Enter chèn nội dung đã thay biến; Esc đóng', async () => {
    const replaceText = jest.fn();
    render(<Harness replaceText={replaceText} triggers={[quickReplyTrigger({ customerName: 'Anh Nam', staffName: 'Lan' })]} />);
    const box = screen.getByRole('textbox', { name: 'Nhập tin nhắn' }) as HTMLTextAreaElement;
    type(box, '/');
    const picker = await screen.findByRole('listbox', { name: 'Mẫu trả lời nhanh' });
    await waitFor(() => expect(within(picker).getAllByRole('option')).toHaveLength(2));
    // Mẫu riêng trước mẫu chung; nhãn Riêng/Chung.
    expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('/chaoChào kháchRiêng'), expect.stringContaining('/baogiaBáo giáChung')]);
    type(box, 'Dạ /ch');
    await waitFor(() => expect(within(screen.getByRole('listbox', { name: 'Mẫu trả lời nhanh' })).getAllByRole('option')).toHaveLength(1));
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(replaceText).toHaveBeenCalledWith(3, 6, 'Chào Anh Nam, em là Lan bên Minh Phát.'));
    expect(screen.queryByRole('listbox', { name: 'Mẫu trả lời nhanh' })).toBeNull();

    type(box, '/bao');
    expect(await screen.findByRole('listbox', { name: 'Mẫu trả lời nhanh' })).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Mẫu trả lời nhanh' })).toBeNull();
    // Mũi tên xuống rồi bấm chuột: chọn đúng mẫu.
    type(box, '/');
    const again = await screen.findByRole('listbox', { name: 'Mẫu trả lời nhanh' });
    await waitFor(() => expect(within(again).getAllByRole('option')).toHaveLength(2));
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    await waitFor(() => expect(within(again).getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true'));
    fireEvent.click(within(again).getAllByRole('option')[1]);
    await waitFor(() => expect(replaceText).toHaveBeenLastCalledWith(0, 1, 'Em gửi báo giá ạ.'));
    // Danh sách mẫu chỉ tải một lần (nhớ 60 giây).
    expect(mockStaffApi.quickReplies).toHaveBeenCalledTimes(1);
  });

  it('chưa có mẫu: hướng dẫn tạo; "Quản lý mẫu" mở hộp quản lý', async () => {
    mockStaffApi.quickReplies.mockResolvedValue({ canManageShared: false, items: [] });
    const onManage = jest.fn();
    render(<Harness replaceText={jest.fn()} triggers={[quickReplyTrigger({}, onManage)]} />);
    type(screen.getByRole('textbox', { name: 'Nhập tin nhắn' }) as HTMLTextAreaElement, '/');
    expect(await screen.findByText(/Chưa có mẫu nào/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Quản lý mẫu' }));
    expect(onManage).toHaveBeenCalled();
  });

  it('chỗ cắm "#": phần khác đăng ký bảng của mình cho ô soạn mà không sửa khung chat', async () => {
    const off = registerConnectComposerTrigger('staff', { char: '#', render: ({ query, insert }) => <button type="button" onClick={() => insert(`#${query.toUpperCase()}`)}>Đơn {query}</button> });
    const replaceText = jest.fn();
    render(<Harness replaceText={replaceText} triggers={[]} />);
    type(screen.getByRole('textbox', { name: 'Nhập tin nhắn' }) as HTMLTextAreaElement, 'xem #so1');
    fireEvent.click(await screen.findByRole('button', { name: 'Đơn so1' }));
    expect(replaceText).toHaveBeenCalledWith(4, 8, '#SO1');
    act(() => off());
  });
});

describe('hộp quản lý mẫu trả lời nhanh', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetQuickReplyCache();
  });

  it('Của tôi | Dùng chung; người không có quyền không thêm được mẫu chung; tạo mẫu riêng có biến', async () => {
    mockStaffApi.quickReplies.mockResolvedValue(LIST);
    render(<QuickRepliesManager onClose={jest.fn()} />);
    expect(await screen.findByText('Chào khách')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sửa mẫu Chào khách' })).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Dùng chung' }));
    expect(screen.getByText('Báo giá')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sửa mẫu Báo giá' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Thêm mẫu/ })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Của tôi' }));
    fireEvent.click(screen.getByRole('button', { name: /Thêm mẫu/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Tên mẫu' }), { target: { value: 'Cảm ơn' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Từ gõ tắt' }), { target: { value: 'Cảm ơn' } });
    expect(screen.getByText('/cam-on')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Nội dung mẫu' }), { target: { value: 'Cảm ơn ' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Tên khách' }));
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Nội dung mẫu' }) as HTMLTextAreaElement).value).toContain('{ten_khach}'));
    expect(screen.queryByRole('checkbox', { name: /Dùng chung cho cả công ty/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu mẫu' }));
    await waitFor(() => expect(mockStaffApi.createQuickReply).toHaveBeenCalledWith(expect.objectContaining({ title: 'Cảm ơn', shortcut: 'Cảm ơn', shared: false })));
  });

  it('người có quyền: thêm mẫu ở nhóm Dùng chung là mẫu chung', async () => {
    mockStaffApi.quickReplies.mockResolvedValue({ ...LIST, canManageShared: true });
    render(<QuickRepliesManager onClose={jest.fn()} initialTab="shared" />);
    fireEvent.click(await screen.findByRole('button', { name: /Thêm mẫu dùng chung/ }));
    expect((screen.getByRole('checkbox', { name: /Dùng chung cho cả công ty/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Tên mẫu' }), { target: { value: 'Giờ làm việc' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Nội dung mẫu' }), { target: { value: 'Công ty làm việc 8:00–17:00.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu mẫu' }));
    await waitFor(() => expect(mockStaffApi.createQuickReply).toHaveBeenCalledWith(expect.objectContaining({ shared: true, shortcut: null })));
  });
});
