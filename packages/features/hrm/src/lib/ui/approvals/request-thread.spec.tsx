/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { HrmRequestComment } from '@enterprise-platform/contracts-hrm';
import { hrmFetch } from '../../hrm-api';
import { RequestThread } from './request-thread';

jest.mock('../../hrm-api', () => ({
  HrmApiError: class extends Error {
    status = 0;
  },
  hrmFetch: jest.fn(),
}));
jest.mock('../../hrm-attachment-upload', () => ({ uploadHrmAttachment: jest.fn() }));
const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;

const comment = (over: Partial<HrmRequestComment> = {}): HrmRequestComment => ({
  id: 'c1',
  requestKind: 'leave',
  requestId: 'r1',
  authorUserId: 'me',
  authorName: 'Tôi',
  kind: 'COMMENT',
  decision: null,
  body: 'Ghi nhầm',
  mentions: [],
  createdAt: '2026-12-10T03:00:00.000Z',
  editedAt: null,
  mine: true,
  ...over,
});

let list: HrmRequestComment[];
let closed = false;
const patches = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH');

beforeEach(() => {
  closed = false;
  list = [comment(), comment({ id: 'c2', mine: false, authorName: 'Người khác', body: 'Tin của người khác' })];
  fetchMock.mockReset();
  fetchMock.mockImplementation((async (path: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      const sent = JSON.parse(String(init.body)) as { body: string };
      list = list.map((c) => (path.endsWith(c.id) ? { ...c, body: sent.body, editedAt: '2026-12-10T04:00:00.000Z' } : c));
      return { data: { id: 'c1', changed: true } };
    }
    return { data: list, closed };
  }) as never);
});

describe('RequestThread: sửa ý kiến của chính mình', () => {
  it('chỉ trao đổi của mình mới có nút Sửa', async () => {
    render(<RequestThread kind="leave" requestId="r1" />);
    await screen.findByText('Ghi nhầm');
    expect(screen.getAllByRole('button', { name: 'Sửa trao đổi' })).toHaveLength(1);
  });

  it('ý kiến kèm quyết định duyệt không có nút Sửa', async () => {
    list = [comment({ kind: 'DECISION', decision: 'APPROVE', body: 'Đồng ý' })];
    render(<RequestThread kind="leave" requestId="r1" />);
    await screen.findByText('Đồng ý');
    expect(screen.queryByRole('button', { name: 'Sửa trao đổi' })).toBeNull();
  });

  it('sửa và lưu: gửi PATCH đúng nội dung rồi hiện nhãn "đã sửa"', async () => {
    render(<RequestThread kind="leave" requestId="r1" />);
    await screen.findByText('Ghi nhầm');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa trao đổi' }));
    const box = screen.getByLabelText('Sửa nội dung trao đổi') as HTMLTextAreaElement;
    expect(box.value).toBe('Ghi nhầm');
    fireEvent.change(box, { target: { value: 'Đã sửa lại cho đúng' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    const [path, init] = patches()[0];
    expect(path).toBe('/request-comments/c1');
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({ kind: 'leave', requestId: 'r1', body: 'Đã sửa lại cho đúng', mentionUserIds: [] });
    await screen.findByText('Đã sửa lại cho đúng');
    expect(screen.getByText('đã sửa')).toBeTruthy();
    expect(screen.queryByLabelText('Sửa nội dung trao đổi')).toBeNull();
  });

  it('huỷ sửa thì không gọi máy chủ; nội dung trống thì không cho lưu', async () => {
    render(<RequestThread kind="leave" requestId="r1" />);
    await screen.findByText('Ghi nhầm');
    fireEvent.click(screen.getByRole('button', { name: 'Sửa trao đổi' }));
    fireEvent.change(screen.getByLabelText('Sửa nội dung trao đổi'), { target: { value: '   ' } });
    expect((screen.getByRole('button', { name: 'Lưu' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(screen.queryByLabelText('Sửa nội dung trao đổi')).toBeNull();
    expect(patches()).toHaveLength(0);
  });

  it('đơn đã hoàn thành/huỷ (luồng đóng viết mới) vẫn sửa được ý kiến của mình', async () => {
    closed = true;
    render(<RequestThread kind="leave" requestId="r1" />);
    await screen.findByText(/không thể trao đổi thêm/);
    expect(screen.getByRole('button', { name: 'Sửa trao đổi' })).toBeTruthy();
  });

  it('giữ người được nhắc còn trong nội dung, bỏ người đã bị xoá tên', async () => {
    list = [comment({ body: 'Nhờ @An và @Bình xem', mentions: [{ userId: 'u-an', name: 'An' }, { userId: 'u-binh', name: 'Bình' }] })];
    render(<RequestThread kind="leave" requestId="r1" />);
    await screen.findByText(/Nhờ/);
    fireEvent.click(screen.getByRole('button', { name: 'Sửa trao đổi' }));
    fireEvent.change(screen.getByLabelText('Sửa nội dung trao đổi'), { target: { value: 'Nhờ @An xem' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(JSON.parse(String((patches()[0][1] as RequestInit).body)).mentionUserIds).toEqual(['u-an']);
  });
});
