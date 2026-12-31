/** @jest-environment jsdom */
import type { DocumentSummary, ProjectMember } from '@enterprise-platform/contracts-workspace';
import type { WorkChatMessage, WorkThreadPaneProps } from '@enterprise-platform/feature-chat/work-thread';
import type { AssistantSummaryProps } from '@enterprise-platform/feature-module-shell';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ChatDrawer, type ChatDrawerProps } from './chat-drawer';

/**
 * Khung trao đổi của phân hệ Dự án & Công việc dựng bằng luồng trao đổi DÙNG CHUNG của chat (`WorkThreadPane`): ở đây chỉ kiểm phần
 * riêng của phân hệ (truyền đúng kênh, quyền, thành viên, tài liệu, Trợ lý tóm tắt, khung ngăn kéo); thao tác tin của luồng chung
 * được kiểm ở gói chat.
 */
let mockPane: WorkThreadPaneProps | undefined;
const mockAttach = jest.fn();
const mockJump = jest.fn();
const mockLoadOlderUntil = jest.fn();
let mockMessages: WorkChatMessage[] = [];
jest.mock('@enterprise-platform/feature-chat/work-thread', () => ({
  openChat: jest.fn(),
  ChatIconButton: ({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) => (
    <button type="button" aria-label={label} onClick={onClick}>
      {children}
    </button>
  ),
  WorkThreadPane: (props: WorkThreadPaneProps) => {
    mockPane = props;
    return (
      <div>
        {props.renderHeader?.({
          tools: <span>Nút chuẩn</span>,
          messages: mockMessages,
          hasMore: true,
          loadOlderUntil: mockLoadOlderUntil,
          jumpTo: mockJump,
        })}
        <p>{props.readOnlyNote ?? 'Ô soạn'}</p>
        {props.renderComposerTools?.(mockAttach)}
      </div>
    );
  },
}));
jest.mock('./use-directory', () => ({
  useDirectory: () => ({ people: [], orgNodes: [], degraded: false, loaded: true, nameOf: (id?: string) => `Tên ${id}`, find: () => undefined }),
}));
jest.mock('./document-panel', () => ({
  UploadDialog: ({ open, onDone }: { open: boolean; onDone: (ids: string[]) => void }) =>
    open ? (
      <button type="button" onClick={() => onDone(['d-new'])}>
        Tải xong
      </button>
    ) : null,
}));
jest.mock('@enterprise-platform/feature-module-shell', () => ({
  useAssistantEmbed: () => false,
  AssistantSummary: ({ subject, notes, loadOlder, onOpenNote }: AssistantSummaryProps) => (
    <>
      <button type="button" onClick={() => onOpenNote?.(0)}>
        {`${subject}: ${notes.map((note) => `${note.by} ${note.text}`).join(' | ')}`}
      </button>
      {loadOlder ? (
        <button type="button" onClick={() => void loadOlder(200, true)}>
          Hiện đủ tin
        </button>
      ) : null}
    </>
  ),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  useRealtimeStatus: () => true,
}));

const ME = 'me';
const members = [{ userId: ME, role: 'member' }, { userId: 'other', role: 'member' }] as unknown as ProjectMember[];
const documents = [{ id: 'd1', name: 'Hợp đồng.pdf' }] as unknown as DocumentSummary[];
const message = (id: string, createdBy = ME): WorkChatMessage =>
  ({ id, channelId: 'c1', body: `Nội dung ${id}`, mentions: [], isEdited: false, isDeleted: false, createdBy, createdAt: '2026-12-30T08:00:00Z', updatedAt: '2026-12-30T08:00:00Z' }) as WorkChatMessage;

async function show(patch: Partial<ChatDrawerProps> = {}) {
  const props: ChatDrawerProps = {
    open: true,
    inline: true,
    entityType: 'work_item',
    entityId: 'w1',
    title: 'CV-1 · Việc một',
    members,
    canWrite: true,
    currentUserId: ME,
    projectId: 'p1',
    documents,
    onClose: jest.fn(),
    onChanged: jest.fn(),
    ...patch,
  };
  render(<ChatDrawer {...props} />);
  // Thân khung tải tách: chờ luồng chung dựng xong.
  await waitFor(() => expect(mockPane).toBeDefined());
  return props;
}

beforeEach(() => {
  mockPane = undefined;
  mockMessages = [message('m1', 'other'), message('m2')];
});

afterEach(() => {
  cleanup();
  jest.clearAllMocks();
  document.body.removeAttribute('data-side-drawer');
});

it('dùng luồng trao đổi chung của chat: đúng kênh, dự án, chỉ nhắc thành viên dự án, báo nơi gọi khi luồng đổi', async () => {
  const props = await show({ focusMessageId: 'm9' });
  expect(mockPane).toMatchObject({
    workItemId: 'w1',
    entityType: 'work_item',
    projectId: 'p1',
    title: 'CV-1 · Việc một',
    me: { userId: ME, fullName: `Tên ${ME}` },
    mentionUserIds: [ME, 'other'],
    focusMessageId: 'm9',
    standalone: true,
    open: true,
  });
  expect(mockPane?.readOnlyNote).toBeUndefined();
  expect(mockPane?.uploadDisabledReason).toBeUndefined();
  act(() => mockPane?.onActivity?.());
  expect(props.onChanged).toHaveBeenCalledTimes(1);
});

it('không được gửi: thay ô soạn bằng câu chỉ xem (mặc định hoặc câu nơi gọi truyền); dự án không cho tải tệp mới thì báo lý do', async () => {
  await show({ canWrite: false });
  expect(screen.getByText('Bạn chỉ có quyền xem, không gửi được tin nhắn.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Tài liệu dự án' })).toBeNull();
  cleanup();
  mockPane = undefined;
  await show({ canWrite: false, readOnlyNote: 'Dự án đã lưu trữ.' });
  expect(screen.getByText('Dự án đã lưu trữ.')).toBeTruthy();
  cleanup();
  mockPane = undefined;
  await show({ canUpload: false });
  expect(mockPane?.uploadDisabledReason).toBe('Không tải tệp mới lên được ở dự án này.');
});

it('Trợ lý tóm tắt đọc phần trao đổi đã tải; bấm một việc còn chờ thì cuộn tới đúng tin, cần tin cũ thì nhờ luồng tải thêm', async () => {
  mockLoadOlderUntil.mockResolvedValue([message('m0'), ...mockMessages]);
  await show();
  const summary = screen.getByRole('button', { name: 'CV-1 · Việc một: Tên other Nội dung m1 | Tên me Nội dung m2' });
  fireEvent.click(summary);
  expect(mockJump).toHaveBeenCalledWith('m1');
  fireEvent.click(screen.getByRole('button', { name: 'Hiện đủ tin' }));
  expect(mockLoadOlderUntil).toHaveBeenCalledWith(200, true);
});

it('nút "Tài liệu dự án" của ô soạn: chọn tài liệu có sẵn để đính kèm, hoặc tải tệp vào thư mục rồi đính kèm luôn', async () => {
  const onDocumentUploaded = jest.fn();
  await show({ onDocumentUploaded });
  fireEvent.click(screen.getByRole('button', { name: 'Tài liệu dự án' }));
  const dialog = await screen.findByRole('dialog', { name: /Tài liệu dự án/ });
  expect(within(dialog).getByRole('group', { name: 'Tài liệu có sẵn' })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Tải tệp vào thư mục…' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Tải xong' }));
  expect(mockAttach).toHaveBeenCalledWith({ projectId: 'p1', documentId: 'd-new' });
  expect(onDocumentUploaded).toHaveBeenCalled();
});

it('ngăn kéo: đầu khung "Trao đổi" + tên, nút chuẩn của chat, nút đóng; Esc đóng; ẩn nút chat nổi khi mở', async () => {
  const props = await show({ inline: false });
  const aside = screen.getByRole('complementary', { name: 'Trao đổi về CV-1 · Việc một' });
  expect(within(aside).getByRole('heading', { name: /Trao đổi/ })).toBeTruthy();
  expect(within(aside).getByText('Nút chuẩn')).toBeTruthy();
  expect(document.body.getAttribute('data-side-drawer')).toBe('open');
  fireEvent.click(within(aside).getByRole('button', { name: 'Đóng' }));
  expect(props.onClose).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(props.onClose).toHaveBeenCalledTimes(2);
});

it('đóng (open = false) thì không dựng gì', () => {
  render(
    <ChatDrawer open={false} entityType="project" entityId="p1" title="DA" members={members} canWrite currentUserId={ME} onClose={jest.fn()} onChanged={jest.fn()} />,
  );
  expect(document.body.textContent).toBe('');
  expect(mockPane).toBeUndefined();
});
