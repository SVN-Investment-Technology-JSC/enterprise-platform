/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChatConversationView, ChatGroupInfo, ChatSharedItem, ChatSharedKind, ChatSharedPage } from '@enterprise-platform/contracts-chat';
import { prepareAvatarImage } from './avatar-image';
import { chatApi } from './chat-api';
import { ConversationAvatar } from './conversation-avatar';
import { ConversationInfoPanel, type ConversationInfoPanelProps } from './conversation-info';

jest.mock('./chat-api', () => ({
  chatApi: {
    shared: jest.fn(),
    clearHistory: jest.fn(),
    removeGroupAvatar: jest.fn(),
    update: jest.fn(),
    upload: jest.fn(),
    setGroupAvatar: jest.fn(),
    leave: jest.fn(),
    attachmentUrl: jest.fn(),
    people: jest.fn(async () => ({ people: [] })),
    groupInfo: jest.fn(),
    updateGroupSettings: jest.fn(),
    setMemberRole: jest.fn(),
    transferOwner: jest.fn(),
    dissolveGroup: jest.fn(),
    createInvite: jest.fn(),
    revokeInvite: jest.fn(),
    approveJoin: jest.fn(),
    rejectJoin: jest.fn(),
    removeMember: jest.fn(),
    addMembers: jest.fn(),
    conversation: jest.fn(),
    notes: jest.fn(),
    polls: jest.fn(),
    createNote: jest.fn(),
    updateNote: jest.fn(),
    deleteNote: jest.fn(),
    createPoll: jest.fn(),
    votePoll: jest.fn(),
    addPollOption: jest.fn(),
    closePoll: jest.fn(),
    deletePoll: jest.fn(),
  },
}));

jest.mock('./avatar-image', () => ({ prepareAvatarImage: jest.fn() }));

const api = chatApi as jest.Mocked<typeof chatApi>;
const prepare = prepareAvatarImage as jest.MockedFunction<typeof prepareAvatarImage>;

beforeAll(() => {
  Object.assign(URL, { createObjectURL: jest.fn(() => 'blob:xem-truoc'), revokeObjectURL: jest.fn() });
});

function pickFile(file: File) {
  fireEvent.change(screen.getByTestId('group-avatar-input'), { target: { files: [file] } });
}

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const CREATED = new Date(2026, 10, 5, 8, 7).toISOString();

function conversation(over: Partial<ChatConversationView> = {}): ChatConversationView {
  return {
    id: 'c1',
    kind: 'group',
    title: 'Phòng Kế toán',
    peerUserId: null,
    memberIds: [ME, AN],
    memberCount: 2,
    myRole: 'member',
    muted: false,
    unreadCount: 0,
    unreadMentionCount: 0,
    lastMessage: null,
    lastMessageAt: null,
    createdAt: CREATED,
    avatarVersion: null,
    ...over,
  };
}

function item(kind: ChatSharedKind, index: number, over: Partial<ChatSharedItem> = {}): ChatSharedItem {
  const attachment =
    kind === 'link'
      ? null
      : kind === 'media'
        ? { id: `img-${index}`, fileName: `anh-${index}.jpg`, contentType: 'image/jpeg', sizeBytes: 2048, isImage: true }
        : { id: `file-${index}`, fileName: `bao-cao-${index}.pdf`, contentType: 'application/pdf', sizeBytes: 1536 * 1024, isImage: false };
  return {
    kind,
    key: `m${index}:${kind}:0`,
    messageId: `m${index}`,
    senderId: AN,
    createdAt: CREATED,
    attachment,
    url: kind === 'link' ? `https://www.example.com/trang-${index}` : null,
    isVideo: false,
    ...over,
  };
}

function page(items: ChatSharedItem[], nextBefore: string | null = null): ChatSharedPage {
  return { items, hasMore: nextBefore !== null, nextBefore };
}

function mockShared(byKind: Partial<Record<ChatSharedKind, ChatSharedPage>>) {
  api.shared.mockImplementation(async (_id, kind) => byKind[kind] ?? page([]));
}

function setup(over: Partial<ConversationInfoPanelProps> = {}) {
  const props: ConversationInfoPanelProps = {
    conversation: conversation(),
    title: 'Phòng Kế toán',
    nameOf: (id) => (id === ME ? 'Bạn' : 'Nguyễn Văn An'),
    version: 0,
    onClose: jest.fn(),
    onPrefs: jest.fn(),
    onSearch: jest.fn(),
    onChanged: jest.fn(),
    onCleared: jest.fn(),
    onLeft: jest.fn(),
    onSetGroupAvatar: jest.fn(async () => undefined),
    ...over,
  };
  const view = render(<ConversationInfoPanel {...props} />);
  return Object.assign(props, { rerender: (next: Partial<ConversationInfoPanelProps>) => view.rerender(<ConversationInfoPanel {...props} {...next} />) });
}

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  api.attachmentUrl.mockImplementation(async (id: string) => ({ url: `https://kho.test/${id}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }));
  window.open = jest.fn();
});

describe('Panel "Thông tin hội thoại"', () => {
  it('hiện các mục ảnh/video, tệp, liên kết với tên, dung lượng, ngày dd/MM/yyyy HH:mm', async () => {
    mockShared({
      media: page([item('media', 1), item('media', 2)]),
      file: page([item('file', 3)]),
      link: page([item('link', 4)]),
    });
    setup();
    expect(screen.getByRole('complementary', { name: 'Thông tin hội thoại' })).toBeTruthy();
    expect(screen.getByText('2 thành viên', { selector: 'span[class*="infoSubtitle"]' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Thành viên nhóm' })).toBeTruthy();

    expect(await screen.findByText('bao-cao-3.pdf')).toBeTruthy();
    expect(screen.getByText('1.5 MB · 05/11/2026 08:07')).toBeTruthy();
    expect(screen.getByText('example.com · 05/11/2026 08:07')).toBeTruthy();
    const link = screen.getByRole('link', { name: /trang-4/ });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(await screen.findAllByRole('button', { name: /^Xem ảnh anh-/ })).toHaveLength(2);

    expect(api.shared).toHaveBeenCalledWith('c1', 'media', { limit: 6 });
    expect(api.shared).toHaveBeenCalledWith('c1', 'file', { limit: 3 });
    expect(api.shared).toHaveBeenCalledWith('c1', 'link', { limit: 3 });

    // Bấm tệp PDF: mở khung xem trước ngay trong trang (có nút Tải về), không mở tab mới.
    fireEvent.click(screen.getByText('bao-cao-3.pdf'));
    const dialog = await screen.findByRole('dialog', { name: 'Xem trước bao-cao-3.pdf' });
    await waitFor(() => expect(dialog.querySelector('iframe')?.getAttribute('src')).toBe('https://kho.test/file-3'));
    expect(within(dialog).getByRole('button', { name: 'Tải về' })).toBeTruthy();
  });

  it('mục trống và lỗi tải có thông báo, lỗi thì thử lại được', async () => {
    api.shared.mockImplementation(async (_id, kind) => {
      if (kind === 'file') throw new Error('Máy chủ trả về lỗi (HTTP 500).');
      return page([]);
    });
    setup();
    expect(await screen.findByText('Chưa có ảnh hoặc video nào được chia sẻ.')).toBeTruthy();
    expect(screen.getByText('Chưa có liên kết nào được chia sẻ.')).toBeTruthy();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('HTTP 500');
    mockShared({ file: page([item('file', 1)]) });
    fireEvent.click(within(alert).getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('bao-cao-1.pdf')).toBeTruthy();
  });

  it('thu gọn/mở rộng từng mục và nhớ lựa chọn', async () => {
    mockShared({ file: page([item('file', 1)]) });
    setup();
    expect(await screen.findByText('bao-cao-1.pdf')).toBeTruthy();
    const toggle = screen.getByRole('button', { name: 'File' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('bao-cao-1.pdf')).toBeNull();
    expect(JSON.parse(window.localStorage.getItem('ep-chat:info-sections') ?? '{}').file).toBe(false);
  });

  it('mục đang thu gọn thì không tải', async () => {
    window.localStorage.setItem('ep-chat:info-sections', JSON.stringify({ media: false, file: false, link: true }));
    mockShared({});
    setup();
    await waitFor(() => expect(api.shared).toHaveBeenCalledTimes(1));
    expect(api.shared).toHaveBeenCalledWith('c1', 'link', { limit: 3 });
  });

  it('xoá lịch sử trò chuyện: hỏi lại (nêu rõ chỉ xoá phía mình) rồi gọi đúng API', async () => {
    mockShared({});
    api.clearHistory.mockResolvedValue(undefined);
    const props = setup({ conversation: conversation({ kind: 'direct', title: null, peerUserId: AN, memberIds: [ME, AN], myRole: 'member' }), title: 'Nguyễn Văn An' });
    expect(screen.queryByRole('button', { name: 'Rời nhóm' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thành viên' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá lịch sử trò chuyện' }));
    expect(screen.getByText(/người khác trong cuộc trò chuyện vẫn thấy đầy đủ/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Xoá lịch sử' }));
    });
    expect(api.clearHistory).toHaveBeenCalledWith('c1');
    expect(props.onCleared).toHaveBeenCalledTimes(1);
  });

  it('xoá lịch sử lỗi thì báo lỗi, không coi như đã xoá', async () => {
    mockShared({});
    api.clearHistory.mockRejectedValue(new Error('Không có quyền.'));
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Xoá lịch sử trò chuyện' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Xoá lịch sử' }));
    });
    expect((await screen.findByText('Không có quyền.')).getAttribute('role')).toBe('alert');
    expect(props.onCleared).not.toHaveBeenCalled();
  });

  it('đặt ảnh trong lưới Ảnh/Video làm ảnh nhóm (có xác nhận)', async () => {
    mockShared({ media: page([item('media', 1)]) });
    const props = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Xem ảnh anh-1.jpg' }));
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    fireEvent.click(within(viewer).getByRole('button', { name: 'Đặt làm ảnh nhóm' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Đặt ảnh nhóm' }));
    });
    expect(props.onSetGroupAvatar).toHaveBeenCalledWith(expect.objectContaining({ id: 'img-1', isImage: true }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Xem ảnh' })).toBeNull());
  });

  it('chat 1-1 không có "Đặt làm ảnh nhóm"; video không mở hộp xem ảnh', async () => {
    mockShared({ media: page([item('media', 1), item('media', 2, { isVideo: true, attachment: { id: 'vid-2', fileName: 'clip.mp4', contentType: 'video/mp4', sizeBytes: 10, isImage: false } })]) });
    setup({ conversation: conversation({ kind: 'direct', title: null, peerUserId: AN }), title: 'Nguyễn Văn An', onSetGroupAvatar: undefined });
    fireEvent.click(await screen.findByRole('button', { name: 'Xem ảnh anh-1.jpg' }));
    const viewer = await screen.findByRole('dialog', { name: 'Xem ảnh' });
    expect(within(viewer).queryByRole('button', { name: 'Đặt làm ảnh nhóm' })).toBeNull();
    fireEvent.click(within(viewer).getByRole('button', { name: 'Đóng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xem video clip.mp4' }));
    await waitFor(() => expect(window.open).toHaveBeenCalledWith('https://kho.test/vid-2', '_blank', 'noopener,noreferrer'));
    expect(screen.queryByRole('dialog', { name: 'Xem ảnh' })).toBeNull();
  });

  it('gỡ ảnh nhóm gọi API rồi cập nhật cuộc trò chuyện', async () => {
    mockShared({});
    const updated = conversation({ avatarVersion: null });
    api.removeGroupAvatar.mockResolvedValue(updated);
    const props = setup({ conversation: conversation({ avatarVersion: 3 }) });
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ ảnh nhóm' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Gỡ ảnh' }));
    });
    expect(api.removeGroupAvatar).toHaveBeenCalledWith('c1');
    expect(props.onChanged).toHaveBeenCalledWith(updated);
  });

  it('nhóm chung công ty: nhãn "Nhóm chung công ty", vẫn có mục thành viên; đổi tên/ảnh chỉ khi canManage', () => {
    mockShared({});
    const props = setup({ conversation: conversation({ companyWide: true, myRole: 'member', canManage: false }) });
    expect(screen.getByText(/Nhóm chung công ty · 2 thành viên/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /2 thành viên/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Đổi tên' })).toBeNull();
    props.rerender({ conversation: conversation({ companyWide: true, myRole: 'deputy', canManage: true }) });
    expect(screen.getByRole('button', { name: 'Đổi tên' })).toBeTruthy();
  });

  it('nhóm chung công ty: trưởng nhóm không có nút "Giải tán nhóm"; nhóm thường thì có', () => {
    mockShared({});
    const props = setup({ conversation: conversation({ companyWide: true, myRole: 'owner', canManage: true }) });
    expect(screen.queryByRole('button', { name: /Giải tán nhóm/ })).toBeNull();
    props.rerender({ conversation: conversation({ myRole: 'owner' }) });
    expect(screen.getByRole('button', { name: /Giải tán nhóm/ })).toBeTruthy();
  });

  it('mục Thành viên nhóm mở hộp thành viên; rời nhóm có xác nhận', async () => {
    mockShared({});
    api.leave.mockResolvedValue(undefined);
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: /2 thành viên/ }));
    expect(await screen.findByRole('dialog', { name: 'Thành viên nhóm' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rời nhóm' }));
    const confirm = screen.getAllByRole('button', { name: 'Rời nhóm' });
    await act(async () => {
      fireEvent.click(confirm[confirm.length - 1]);
    });
    expect(api.leave).toHaveBeenCalledWith('c1', { silent: false });
    expect(props.onLeft).toHaveBeenCalled();
  });

  it('rời nhóm trong im lặng: tích ô trong hộp xác nhận thì gửi silent', async () => {
    mockShared({});
    api.leave.mockResolvedValue(undefined);
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Rời nhóm' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Rời nhóm trong im lặng/ }));
    const confirm = screen.getAllByRole('button', { name: 'Rời nhóm' });
    await act(async () => {
      fireEvent.click(confirm[confirm.length - 1]);
    });
    expect(api.leave).toHaveBeenCalledWith('c1', { silent: true });
    expect(props.onLeft).toHaveBeenCalled();
  });

  it('"Xem tất cả" mở kho lưu trữ, "Tải thêm" lấy trang kế bằng nextBefore', async () => {
    api.shared.mockImplementation(async (_id, kind, options) => {
      if (kind !== 'file') return page([]);
      if (options?.limit === 3) return page([item('file', 1)], 'k1');
      if (!options?.before) return page([item('file', 1), item('file', 2)], 'k2');
      return page([item('file', 3)]);
    });
    setup();
    expect(await screen.findByText('bao-cao-1.pdf')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xem tất cả' }));
    const dialog = screen.getByRole('dialog', { name: 'Kho lưu trữ' });
    expect(within(dialog).getByRole('tab', { name: 'File' }).getAttribute('aria-selected')).toBe('true');
    expect(await within(dialog).findByText('bao-cao-2.pdf')).toBeTruthy();
    expect(api.shared).toHaveBeenCalledWith('c1', 'file', { limit: 24 });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tải thêm' }));
    expect(await within(dialog).findByText('bao-cao-3.pdf')).toBeTruthy();
    expect(api.shared).toHaveBeenCalledWith('c1', 'file', { before: 'k2', limit: 24 });
    expect(within(dialog).queryByRole('button', { name: 'Tải thêm' })).toBeNull();
  });

  it('tải lại các mục đang mở khi có tin mới (version tăng)', async () => {
    mockShared({});
    const panel = setup();
    await waitFor(() => expect(api.shared).toHaveBeenCalledTimes(3));
    mockShared({ link: page([item('link', 7)]) });
    panel.rerender({ version: 1 });
    expect(await screen.findByText('https://www.example.com/trang-7')).toBeTruthy();
    expect(api.shared).toHaveBeenCalledTimes(6);
  });
});

describe('ConversationAvatar', () => {
  it('nhóm có ảnh thì hiện ảnh, ảnh lỗi thì về icon nhóm', () => {
    const { container } = render(<ConversationAvatar conversation={conversation({ avatarVersion: 5 })} />);
    const image = container.querySelector('img');
    expect(image?.getAttribute('src')).toBe('/api/platform/v1/chat/conversations/c1/avatar?v=5');
    fireEvent.error(image as HTMLImageElement);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).toBeTruthy();
  });

  it('nhóm chưa có ảnh hiện icon nhóm', () => {
    const { container } = render(<ConversationAvatar conversation={conversation()} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).toBeTruthy();
  });
});

describe('Đổi ảnh nhóm bằng ảnh chọn từ máy', () => {
  const uploaded = { id: 'att-9', fileName: 'anh-nhom.webp', contentType: 'image/webp', sizeBytes: 900, isImage: true };

  it('"Đổi ảnh" mở hộp chọn tệp ảnh; bấm vào ảnh lớn cũng mở', () => {
    mockShared({});
    setup();
    const input = screen.getByTestId('group-avatar-input') as HTMLInputElement;
    expect(input.type).toBe('file');
    expect(input.accept).toBe('image/png,image/jpeg,image/webp,image/gif');
    const click = jest.spyOn(input, 'click').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: /Đổi ảnh$/ }));
    expect(click).toHaveBeenCalledTimes(1);
    const avatarButton = screen.getByRole('button', { name: 'Đổi ảnh nhóm' });
    expect(avatarButton.getAttribute('title')).toBe('Đổi ảnh nhóm');
    fireEvent.click(avatarButton);
    expect(click).toHaveBeenCalledTimes(2);
  });

  it('xem trước rồi Lưu: cắt ảnh, tải lên, đặt làm ảnh nhóm, cập nhật cuộc', async () => {
    mockShared({});
    prepare.mockResolvedValue(new Blob(['webp'], { type: 'image/webp' }));
    let finishUpload: (value: typeof uploaded) => void = () => undefined;
    api.upload.mockImplementation(() => new Promise((resolve) => (finishUpload = resolve)));
    const updated = conversation({ avatarVersion: 7 });
    api.setGroupAvatar.mockResolvedValue(updated);
    const props = setup();
    pickFile(new File(['png'], 'ky-niem.png', { type: 'image/png' }));
    const dialog = screen.getByRole('dialog', { name: 'Đổi ảnh nhóm' });
    expect(within(dialog).getByAltText('Xem trước ảnh nhóm').getAttribute('src')).toBe('blob:xem-truoc');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    const saving = await within(dialog).findByRole('button', { name: /Đang tải lên/ });
    expect((saving as HTMLButtonElement).disabled).toBe(true);
    expect((within(dialog).getByRole('button', { name: 'Huỷ' }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.upload).toHaveBeenCalledWith('c1', expect.any(File));
    const sent = api.upload.mock.calls[0][1];
    expect(sent.name).toBe('anh-nhom.webp');
    expect(sent.type).toBe('image/webp');
    await act(async () => finishUpload(uploaded));
    expect(api.setGroupAvatar).toHaveBeenCalledWith('c1', 'att-9');
    expect(props.onChanged).toHaveBeenCalledWith(updated);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Đổi ảnh nhóm' })).toBeNull());
  });

  it('ảnh GIF gửi nguyên tệp (giữ ảnh động)', async () => {
    mockShared({});
    api.upload.mockResolvedValue({ ...uploaded, contentType: 'image/gif' });
    api.setGroupAvatar.mockResolvedValue(conversation({ avatarVersion: 2 }));
    setup();
    const gif = new File(['gif'], 'vui.gif', { type: 'image/gif' });
    pickFile(gif);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(api.upload).toHaveBeenCalledWith('c1', gif);
  });

  it('chặn loại tệp không phải ảnh và ảnh quá 5 MB, không tải lên', () => {
    mockShared({});
    setup();
    pickFile(new File(['pdf'], 'hop-dong.pdf', { type: 'application/pdf' }));
    expect(screen.getByRole('alert').textContent).toBe('Chỉ nhận ảnh PNG, JPG, WebP hoặc GIF.');
    expect(screen.queryByRole('dialog', { name: 'Đổi ảnh nhóm' })).toBeNull();
    const big = new File(['x'], 'lon.jpg', { type: 'image/jpeg' });
    Object.defineProperty(big, 'size', { value: 5 * 1024 * 1024 + 1 });
    pickFile(big);
    expect(screen.getByRole('alert').textContent).toBe('Ảnh tối đa 5 MB.');
    expect(screen.queryByRole('dialog', { name: 'Đổi ảnh nhóm' })).toBeNull();
    expect(api.upload).not.toHaveBeenCalled();
  });

  it('tải lên lỗi thì báo lỗi, giữ hộp thoại và ảnh cũ', async () => {
    mockShared({});
    prepare.mockResolvedValue(new Blob(['jpg'], { type: 'image/jpeg' }));
    api.upload.mockRejectedValue(new Error('Không tải tệp lên được. Vui lòng thử lại.'));
    const props = setup({ conversation: conversation({ avatarVersion: 3 }) });
    pickFile(new File(['jpg'], 'anh.jpg', { type: 'image/jpeg' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    });
    const dialog = screen.getByRole('dialog', { name: 'Đổi ảnh nhóm' });
    expect(within(dialog).getByRole('alert').textContent).toBe('Không tải tệp lên được. Vui lòng thử lại.');
    expect((within(dialog).getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(false);
    expect(api.setGroupAvatar).not.toHaveBeenCalled();
    expect(props.onChanged).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Huỷ' }));
    expect(screen.queryByRole('dialog', { name: 'Đổi ảnh nhóm' })).toBeNull();
  });

  it('chat 1-1 không có nút đổi ảnh', () => {
    mockShared({});
    setup({ conversation: conversation({ kind: 'direct', title: null, peerUserId: AN }), title: 'Nguyễn Văn An', onSetGroupAvatar: undefined });
    expect(screen.queryByTestId('group-avatar-input')).toBeNull();
    expect(screen.queryByRole('button', { name: /Đổi ảnh/ })).toBeNull();
  });
});

describe('Cuộc chung toàn công ty: đổi ảnh đại diện và tên (người có quyền quản lý)', () => {
  const company = (over: Partial<ChatConversationView> = {}) =>
    conversation({ kind: 'company', title: 'Tất cả nội bộ', myRole: null, memberIds: [], memberCount: 52, ...over });

  it('có quyền (canManage): thấy ảnh bấm đổi được, nút Đổi tên và Đổi ảnh; không có mục Thành viên', () => {
    mockShared({});
    setup({ conversation: company({ canManage: true }), title: 'Tất cả nội bộ' });
    expect(screen.getByRole('button', { name: 'Đổi ảnh đại diện' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Đổi tên$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Đổi ảnh$/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Gỡ ảnh/ })).toBeNull();
    expect(screen.queryByText('Thành viên')).toBeNull();
  });

  it('không có quyền hoặc máy chủ không báo canManage: không thấy nút đổi nào, ảnh không bấm được', () => {
    mockShared({});
    const view = setup({ conversation: company({ canManage: false }), title: 'Tất cả nội bộ' });
    expect(screen.queryByRole('button', { name: /Đổi ảnh/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Đổi tên/ })).toBeNull();
    expect(screen.queryByTestId('group-avatar-input')).toBeNull();
    view.rerender({ conversation: company() });
    expect(screen.queryByRole('button', { name: /Đổi ảnh/ })).toBeNull();
  });

  it('có ảnh: Gỡ ảnh có xác nhận rồi gọi đúng API và cập nhật cuộc', async () => {
    mockShared({});
    const next = company({ canManage: true, avatarVersion: null });
    api.removeGroupAvatar.mockResolvedValue(next);
    const view = setup({ conversation: company({ canManage: true, avatarVersion: 4 }), title: 'Tất cả nội bộ' });
    fireEvent.click(screen.getByRole('button', { name: 'Gỡ ảnh đại diện' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Gỡ ảnh' }));
    await waitFor(() => expect(api.removeGroupAvatar).toHaveBeenCalledWith('c1'));
    await waitFor(() => expect(view.onChanged).toHaveBeenCalledWith(next));
  });

  it('Đổi tên mở hộp thoại nổi; lưu gửi tên mới, "Dùng tên mặc định" gửi chuỗi rỗng', async () => {
    mockShared({});
    api.update.mockImplementation(async (_id, input) => company({ canManage: true, title: input.title || 'Tất cả nội bộ' }));
    const view = setup({ conversation: company({ canManage: true, title: 'Công ty SVN' }), title: 'Công ty SVN' });
    fireEvent.click(screen.getByRole('button', { name: /Đổi tên$/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Đổi tên cuộc trò chuyện chung' });
    const input = within(dialog).getByLabelText('Tên hiển thị') as HTMLInputElement;
    expect(input.value).toBe('Công ty SVN');
    fireEvent.change(input, { target: { value: '  Savina JSC  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith('c1', { title: 'Savina JSC' }));
    await waitFor(() => expect(view.onChanged).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Đổi tên cuộc trò chuyện chung' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /Đổi tên$/ }));
    const again = await screen.findByRole('dialog', { name: 'Đổi tên cuộc trò chuyện chung' });
    fireEvent.click(within(again).getByRole('button', { name: 'Dùng tên mặc định' }));
    await waitFor(() => expect(api.update).toHaveBeenLastCalledWith('c1', { title: '' }));
  });

  it('lỗi từ máy chủ hiện ngay trong hộp, hộp không đóng', async () => {
    mockShared({});
    api.update.mockRejectedValue(new Error('Bạn không có quyền đổi tên của cuộc trò chuyện chung toàn công ty.'));
    setup({ conversation: company({ canManage: true }), title: 'Tất cả nội bộ' });
    fireEvent.click(screen.getByRole('button', { name: /Đổi tên$/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Đổi tên cuộc trò chuyện chung' });
    fireEvent.change(within(dialog).getByLabelText('Tên hiển thị'), { target: { value: 'Tên mới' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/không có quyền đổi tên/);
  });

  it('ConversationAvatar: cuộc chung có ảnh thì hiện ảnh, chưa có thì icon toà nhà', () => {
    const withImage = render(<ConversationAvatar conversation={company({ avatarVersion: 2 })} />);
    expect(withImage.container.querySelector('img')?.getAttribute('src')).toBe('/api/platform/v1/chat/conversations/c1/avatar?v=2');
    withImage.unmount();
    const plain = render(<ConversationAvatar conversation={company()} />);
    expect(plain.container.querySelector('img')).toBeNull();
    expect(plain.container.querySelector('svg')).toBeTruthy();
  });
});

/* ------------------------- Bố cục kiểu Zalo (nhóm, 1-1) ------------------------- */

const BINH = 'aaaaaaaa-0000-4000-8000-000000000003';
const names: Record<string, string> = { [ME]: 'Bạn', [AN]: 'Nguyễn Văn An', [BINH]: 'Trần Bình' };

function groupInfo(over: Partial<ChatGroupInfo> = {}): ChatGroupInfo {
  return {
    settings: { membersEditInfo: true, membersPin: true, membersPost: true, joinApproval: false },
    members: [
      { userId: ME, role: 'owner', joinedAt: CREATED },
      { userId: AN, role: 'deputy', joinedAt: CREATED },
      { userId: BINH, role: 'member', joinedAt: CREATED },
    ],
    inviteToken: null,
    joinRequests: [],
    ...over,
  };
}

function board(over: Partial<NonNullable<ConversationInfoPanelProps['board']>> = {}): NonNullable<ConversationInfoPanelProps['board']> {
  return { notes: [], polls: [], loaded: true, setNotes: jest.fn(), setPolls: jest.fn(), reload: jest.fn(async () => undefined), ...over };
}

function setupGroup(role: 'owner' | 'deputy' | 'member', over: Partial<ConversationInfoPanelProps> = {}, info: ChatGroupInfo = groupInfo()) {
  api.groupInfo.mockResolvedValue(info);
  mockShared({});
  return setup({
    conversation: conversation({ myRole: role, memberIds: [ME, AN, BINH], memberCount: 3 }),
    nameOf: (id) => names[id] ?? 'Người dùng',
    me: ME,
    board: board(),
    ...over,
  });
}

describe('Panel "Thông tin hội thoại" theo bố cục Zalo', () => {
  it('nhóm: thứ tự mục Thành viên nhóm, Bảng tin nhóm, Ảnh/Video, File, Link, Thiết lập bảo mật', async () => {
    setupGroup('owner', { onOpenReminders: jest.fn() });
    const titles = screen.getAllByRole('button', { expanded: true }).map((button) => button.textContent);
    expect(titles).toEqual(['Thành viên nhóm', 'Bảng tin nhóm', 'Ảnh/Video', 'File', 'Link', 'Thiết lập bảo mật']);
    expect(screen.getByRole('button', { name: 'Danh sách nhắc hẹn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ghi chú' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bình chọn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ẩn trò chuyện' })).toBeTruthy();
  });

  it('hàng nút nhanh của nhóm: Tắt thông báo, Ghim hội thoại, Thêm thành viên, Quản lý nhóm (chỉ trưởng/phó nhóm), Tìm tin nhắn', () => {
    setupGroup('owner');
    const group = screen.getByRole('group', { name: 'Thao tác nhanh' });
    expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Tắt thông báo',
      'Ghim hội thoại',
      'Thêm thành viên',
      'Quản lý nhóm',
      'Tìm tin nhắn',
    ]);
  });

  it('thành viên thường không thấy "Quản lý nhóm"; phó nhóm thấy', () => {
    const view = setupGroup('member');
    expect(screen.queryByRole('button', { name: 'Quản lý nhóm' })).toBeNull();
    view.rerender({ conversation: conversation({ myRole: 'deputy', memberIds: [ME, AN, BINH], memberCount: 3 }) });
    expect(screen.getByRole('button', { name: 'Quản lý nhóm' })).toBeTruthy();
  });

  it('Tắt thông báo có hạn: menu 1 giờ / 4 giờ / 8:00 sáng mai / đến khi mở lại; đang tắt thì "Bật thông báo"', () => {
    const props = setupGroup('owner');
    fireEvent.click(screen.getByRole('button', { name: 'Tắt thông báo' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Trong 1 giờ', 'Trong 4 giờ', 'Cho đến 8:00 sáng mai', 'Cho đến khi mở lại']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Trong 1 giờ' }));
    const patch = (props.onPrefs as jest.Mock).mock.calls[0][0] as { muted: boolean; mutedUntil: string };
    expect(patch.muted).toBe(true);
    expect(Date.parse(patch.mutedUntil) - Date.now()).toBeGreaterThan(3_500_000);
    fireEvent.click(screen.getByRole('button', { name: 'Tắt thông báo' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cho đến khi mở lại' }));
    expect((props.onPrefs as jest.Mock).mock.calls[1][0]).toEqual({ muted: true, mutedUntil: null });
    props.rerender({ conversation: conversation({ myRole: 'owner', muted: true, mutedUntil: null }) });
    fireEvent.click(screen.getByRole('button', { name: 'Bật thông báo' }));
    expect((props.onPrefs as jest.Mock).mock.calls[2][0]).toEqual({ muted: false });
  });

  it('Ghim hội thoại và Ẩn trò chuyện gọi onPrefs; Tìm tin nhắn gọi onSearch', () => {
    const props = setupGroup('member');
    fireEvent.click(screen.getByRole('button', { name: 'Ghim hội thoại' }));
    expect(props.onPrefs).toHaveBeenLastCalledWith({ pinned: true });
    fireEvent.click(screen.getByRole('button', { name: 'Ẩn trò chuyện' }));
    expect(props.onPrefs).toHaveBeenLastCalledWith({ hidden: true });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm tin nhắn' }));
    expect(props.onSearch).toHaveBeenCalled();
    props.rerender({ conversation: conversation({ myRole: 'member', pinnedAt: CREATED }) });
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ ghim hội thoại' }));
    expect(props.onPrefs).toHaveBeenLastCalledWith({ pinned: false });
  });

  it('chat 1-1: nút "Tạo nhóm trò chuyện", không có Thành viên nhóm / Bảng tin nhóm; hiện Nhóm chung', async () => {
    mockShared({});
    const group = conversation({ id: 'g1', title: 'Nhóm dự án', memberIds: [ME, AN, BINH], memberCount: 3 });
    const onOpenConversation = jest.fn();
    setup({
      conversation: conversation({ kind: 'direct', title: null, peerUserId: AN, memberIds: [ME, AN], myRole: 'member' }),
      me: ME,
      commonGroups: [group],
      onOpenConversation,
      onOpenReminders: jest.fn(),
    });
    expect(screen.getByRole('button', { name: 'Tạo nhóm trò chuyện' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Thêm thành viên' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thành viên nhóm' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Bảng tin nhóm' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Danh sách nhắc hẹn' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Nhóm dự án/ }));
    expect(onOpenConversation).toHaveBeenCalledWith(group);
    expect(screen.queryByRole('button', { name: 'Rời nhóm' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Giải tán nhóm' })).toBeNull();
  });

  it('cuộc chung toàn công ty: chỉ có Tắt thông báo và Tìm tin nhắn (không ghim, không thành viên)', () => {
    mockShared({});
    setup({ conversation: conversation({ kind: 'company', title: null, myRole: null, memberIds: [], memberCount: 120 }), onPrefs: jest.fn() });
    const group = screen.getByRole('group', { name: 'Thao tác nhanh' });
    expect(within(group).getAllByRole('button').map((button) => button.textContent)).toEqual(['Tắt thông báo', 'Tìm tin nhắn']);
  });

  it('Giải tán nhóm chỉ có ở trưởng nhóm, có xác nhận rồi gọi API và rời cuộc', async () => {
    api.dissolveGroup.mockResolvedValue(undefined);
    const owner = setupGroup('owner');
    fireEvent.click(screen.getByRole('button', { name: 'Giải tán nhóm' }));
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Giải tán nhóm' }).pop() as HTMLElement);
    });
    expect(api.dissolveGroup).toHaveBeenCalledWith('c1');
    expect(owner.onLeft).toHaveBeenCalled();
  });

  it('Giải tán nhóm không có ở phó nhóm', () => {
    setupGroup('deputy');
    expect(screen.queryByRole('button', { name: 'Giải tán nhóm' })).toBeNull();
  });

  it('Tin nhắn đã ghim: liệt kê, bấm nhảy tới tin; bỏ ghim chỉ khi nhóm cho phép thành viên ghim', () => {
    const pin = {
      message: { id: 'm9', conversationId: 'c1', senderId: AN, kind: 'text', body: 'Họp 9h thứ hai', mentions: [], replyTo: null, attachments: [], reactions: [], systemEvent: null, clientId: null, isEdited: false, isDeleted: false, createdAt: CREATED, updatedAt: CREATED },
      pinnedBy: AN,
      pinnedAt: CREATED,
    } as const;
    const props = setupGroup('member', { pins: [pin], onJumpToMessage: jest.fn(), onUnpin: jest.fn() });
    expect(screen.getByRole('button', { name: 'Tin nhắn đã ghim (1)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Họp 9h thứ hai/ }));
    expect(props.onJumpToMessage).toHaveBeenCalledWith('m9');
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ ghim' }));
    expect(props.onUnpin).toHaveBeenCalledWith('m9');
    props.rerender({ conversation: conversation({ myRole: 'member', groupSettings: { membersEditInfo: true, membersPin: false, membersPost: true, joinApproval: false } }) });
    expect(screen.queryByRole('button', { name: 'Bỏ ghim' })).toBeNull();
  });

  it('Thiết lập bảo mật hiện link tham gia nhóm khi đã bật', async () => {
    setupGroup('owner', {}, groupInfo({ inviteToken: 'abcdefghijklmnop1234' }));
    expect(await screen.findByText(/#chat\/join\/abcdefghijklmnop1234/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sao chép link tham gia nhóm' })).toBeTruthy();
  });

  it('đổi tên nhóm theo quyền: thành viên không được khi nhóm tắt "đổi tên & ảnh"; trưởng nhóm vẫn được', () => {
    const locked = conversation({ myRole: 'member', groupSettings: { membersEditInfo: false, membersPin: true, membersPost: true, joinApproval: false } });
    const view = setupGroup('member', { conversation: locked });
    expect(screen.queryByRole('button', { name: 'Đổi tên' })).toBeNull();
    view.rerender({ conversation: { ...locked, myRole: 'owner' } });
    expect(screen.getByRole('button', { name: 'Đổi tên' })).toBeTruthy();
  });

  it('hộp Thành viên nhóm: nhãn Trưởng nhóm/Phó nhóm, tìm theo tên, menu theo vai trò', async () => {
    setupGroup('owner');
    fireEvent.click(screen.getByRole('button', { name: /3 thành viên/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Thành viên nhóm' });
    await waitFor(() => expect(within(dialog).getByText('Phó nhóm')).toBeTruthy());
    expect(within(dialog).getByText('Trưởng nhóm')).toBeTruthy();
    // Vẫn xem được theo phòng ban như hộp thông tin nhóm cũ.
    expect(within(dialog).getByRole('tab', { name: 'Theo phòng ban' })).toBeTruthy();
    fireEvent.change(within(dialog).getByRole('searchbox', { name: 'Tìm thành viên' }), { target: { value: 'binh' } });
    expect(within(dialog).queryByText('Nguyễn Văn An')).toBeNull();
    expect(within(dialog).getByText('Trần Bình')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tuỳ chọn Trần Bình' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Nhắn tin', 'Bổ nhiệm làm phó nhóm', 'Nhường quyền trưởng nhóm', 'Mời ra khỏi nhóm']);
    api.setMemberRole.mockResolvedValue(groupInfo());
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Bổ nhiệm làm phó nhóm' }));
    });
    expect(api.setMemberRole).toHaveBeenCalledWith('c1', BINH, 'deputy');
  });

  it('phó nhóm chỉ mời được thành viên thường ra, không bổ nhiệm; thành viên thường không có mục mời ra', async () => {
    const view = setupGroup('deputy');
    fireEvent.click(screen.getByRole('button', { name: /3 thành viên/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Thành viên nhóm' });
    await waitFor(() => expect(within(dialog).getByText('Trưởng nhóm')).toBeTruthy());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tuỳ chọn Trần Bình' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Nhắn tin', 'Mời ra khỏi nhóm']);
    // Chính mình không có menu; thành viên thường không có mục mời ra (máy chủ cũng chặn).
    expect(within(dialog).queryByRole('button', { name: 'Tuỳ chọn Bạn' })).toBeNull();
    expect(view.onChanged).not.toHaveBeenCalled();
  });

  it('Quản lý nhóm: bật/tắt quyền thành viên gọi API; duyệt thành viên mới; link tham gia nhóm', async () => {
    const request = { userId: BINH, requestedBy: AN, requestedAt: CREATED };
    api.updateGroupSettings.mockResolvedValue(groupInfo({ settings: { membersEditInfo: false, membersPin: true, membersPost: true, joinApproval: false }, joinRequests: [request] }));
    api.approveJoin.mockResolvedValue(groupInfo());
    api.conversation.mockResolvedValue(conversation({ myRole: 'owner', memberCount: 4 }));
    api.createInvite.mockResolvedValue(groupInfo({ inviteToken: 'abcdefghijklmnop1234' }));
    const props = setupGroup('owner', {}, groupInfo({ joinRequests: [request] }));
    fireEvent.click(screen.getByRole('button', { name: 'Quản lý nhóm' }));
    const dialog = await screen.findByRole('dialog', { name: 'Quản lý nhóm' });
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('switch', { name: 'Thay đổi tên & ảnh đại diện của nhóm' }));
    });
    expect(api.updateGroupSettings).toHaveBeenCalledWith('c1', { membersEditInfo: false });
    expect(props.onChanged).toHaveBeenCalledWith(expect.objectContaining({ groupSettings: expect.objectContaining({ membersEditInfo: false }) }));
    await waitFor(() => expect(within(dialog).getByText('Chờ duyệt (1)')).toBeTruthy());
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Duyệt' }));
    });
    expect(api.approveJoin).toHaveBeenCalledWith('c1', BINH);
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('switch', { name: 'Cho phép dùng link tham gia nhóm' }));
    });
    expect(api.createInvite).toHaveBeenCalledWith('c1');
    expect(within(dialog).getByRole('button', { name: 'Sao chép link' })).toBeTruthy();
  });

  it('Ghi chú: tạo ghi chú ghim gọi API và báo danh sách mới', async () => {
    const saved = { id: 'n1', title: 'Lịch họp', body: 'Thứ hai 9h', pinned: true, createdBy: ME, createdAt: CREATED, updatedBy: ME, updatedAt: CREATED };
    api.createNote.mockResolvedValue(saved);
    const props = setupGroup('member');
    fireEvent.click(screen.getByRole('button', { name: 'Ghi chú' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ghi chú' });
    expect(within(dialog).getByText('Chưa có ghi chú nào.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tạo ghi chú' }));
    const edit = await screen.findByRole('dialog', { name: 'Tạo ghi chú' });
    fireEvent.change(within(edit).getByLabelText('Tiêu đề'), { target: { value: 'Lịch họp' } });
    fireEvent.change(within(edit).getByLabelText('Nội dung'), { target: { value: 'Thứ hai 9h' } });
    fireEvent.click(within(edit).getByLabelText('Ghim lên đầu hội thoại'));
    await act(async () => {
      fireEvent.click(within(edit).getByRole('button', { name: 'Lưu' }));
    });
    expect(api.createNote).toHaveBeenCalledWith('c1', { title: 'Lịch họp', body: 'Thứ hai 9h', pinned: true });
    expect(props.board?.setNotes).toHaveBeenCalledWith([saved]);
  });

  it('Bình chọn: thành viên không có quyền tạo thì không thấy nút Tạo bình chọn', async () => {
    setupGroup('member', { conversation: conversation({ myRole: 'member', memberIds: [ME, AN, BINH], memberCount: 3, groupSettings: { membersEditInfo: true, membersPin: false, membersPost: true, joinApproval: false } }) });
    fireEvent.click(screen.getByRole('button', { name: 'Bình chọn' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bình chọn' });
    expect(within(dialog).getByText('Chưa có bình chọn nào.')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Tạo bình chọn' })).toBeNull();
  });
});
